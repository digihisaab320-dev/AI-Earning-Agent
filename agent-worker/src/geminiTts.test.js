import test from "node:test";
import assert from "node:assert/strict";
import { extractGeminiTtsAudio } from "./index.js";

const audio = Buffer.from("RIFF" + "WAVE" + "f".repeat(160)).toString("base64");

test("extracts audio from Interactions model_output steps", () => {
  assert.equal(extractGeminiTtsAudio({
    steps: [{ type: "model_output", content: [{ type: "audio", data: audio }] }]
  }), audio);
});

test("extracts audio from generateContent inlineData and inline_data", () => {
  assert.equal(extractGeminiTtsAudio({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: audio } }] } }]
  }), audio);
  assert.equal(extractGeminiTtsAudio({
    candidates: [{ content: { parts: [{ inline_data: { mime_type: "audio/wav", data: audio } }] } }]
  }), audio);
});

test("ignores non-audio inline payloads", () => {
  assert.throws(() => extractGeminiTtsAudio({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: audio } }] } }]
  }), /NARRATION_AUDIO_MISSING/);
});

test("reports missing, oversized and malformed audio distinctly", () => {
  assert.throws(() => extractGeminiTtsAudio({ steps: [] }), /NARRATION_AUDIO_MISSING/);
  assert.equal(extractGeminiTtsAudio({
    output_audio: { data: "A".repeat(8_000_004) }
  }).length, 8_000_004);
  assert.throws(() => extractGeminiTtsAudio({
    output_audio: { data: "A".repeat(16_000_004) }
  }), /NARRATION_AUDIO_TOO_LARGE/);
  assert.throws(() => extractGeminiTtsAudio({
    output_audio: { data: "!".repeat(120) }
  }), /NARRATION_AUDIO_INVALID_BASE64/);
});
