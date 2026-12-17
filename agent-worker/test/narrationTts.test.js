import test from "node:test";
import assert from "node:assert/strict";
import { requestGeminiTtsAudio, validateGeminiTtsLanguage } from "../src/index.js";

test("allows supported English and Hindi narration but blocks unsupported Urdu without fallback", () => {
  assert.equal(validateGeminiTtsLanguage("English"), "English");
  assert.equal(validateGeminiTtsLanguage("Hindi"), "Hindi");
  assert.throws(() => validateGeminiTtsLanguage("Urdu"), /NARRATION_LANGUAGE_UNSUPPORTED/);
  assert.throws(() => validateGeminiTtsLanguage("Arabic"), /NARRATION_LANGUAGE_UNSUPPORTED/);
});

test("requests expressive Gemini 3.8 TTS audio using only the supplied account key", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({
      output_audio: { data: "UklGRiQAAABX" + "A".repeat(180) }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await requestGeminiTtsAudio(
      "user-specific-gemini-key",
      "Imagine standing at the edge of a vast ocean.",
      "Aoede",
      "Warm, natural storyteller with clear pauses and gentle emphasis."
    );
    assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/interactions");
    assert.equal(request.init.headers["x-goog-api-key"], "user-specific-gemini-key");
    const body = JSON.parse(request.init.body);
    assert.equal(body.model, "gemini-3.8-flash-tts");
    assert.equal(body.input[0].content[0].text, "Imagine standing at the edge of a vast ocean.");
    assert.equal(body.input[0].content[0].annotations[0].style, "Warm, natural storyteller with clear pauses and gentle emphasis.");
    assert.deepEqual(body.generation_config.speech_config, [{ voice: "Aoede" }]);
    assert.equal(result.mimeType, "audio/wav");
    assert.equal(result.audioBase64, "UklGRiQAAABX" + "A".repeat(180));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("extracts WAV audio from the raw REST steps payload", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    steps: [{ type: "model_output", content: [{ type: "audio", data: "UklGRiQAAABX" + "B".repeat(180) }] }]
  }), { status: 200 });
  try {
    const result = await requestGeminiTtsAudio("user-key", "This is a natural narration test.");
    assert.equal(result.audioBase64, "UklGRiQAAABX" + "B".repeat(180));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects oversized narration and unknown voices before calling the provider", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("unexpected fetch"); };
  try {
    await assert.rejects(() => requestGeminiTtsAudio("valid-key", "x".repeat(5001)), /NARRATION_TEXT_MUST_BE_1_TO_5000_CHARACTERS/);
    await assert.rejects(() => requestGeminiTtsAudio("valid-key", "Hello", "UnknownVoice"), /NARRATION_VOICE_UNSUPPORTED/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("surfaces free-tier quota and access errors without paid fallback", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("{}", { status: 429 });
    await assert.rejects(() => requestGeminiTtsAudio("valid-key", "Hello"), /NARRATION_FREE_TIER_QUOTA_EXCEEDED/);
    globalThis.fetch = async () => new Response("{}", { status: 403 });
    await assert.rejects(() => requestGeminiTtsAudio("valid-key", "Hello"), /NARRATION_PROVIDER_AUTH_OR_FREE_TIER_UNAVAILABLE/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects empty or malformed audio payloads", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ steps: [] }), { status: 200 });
  try {
    await assert.rejects(() => requestGeminiTtsAudio("valid-key", "Hello"), /NARRATION_AUDIO_MISSING_OR_TOO_LARGE/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
