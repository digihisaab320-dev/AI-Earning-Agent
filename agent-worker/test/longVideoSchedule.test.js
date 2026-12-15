import test from "node:test";
import assert from "node:assert/strict";
import { isLongVideoScheduleDay } from "../src/index.js";

test("weekly long video schedule uses Saudi Wednesday and Saturday", () => {
  assert.equal(isLongVideoScheduleDay("2026-12-16"), true); // Wednesday
  assert.equal(isLongVideoScheduleDay("2026-12-19"), true); // Saturday
  assert.equal(isLongVideoScheduleDay("2026-12-15"), false); // Tuesday
  assert.equal(isLongVideoScheduleDay("2026-12-20"), false); // Sunday
});

test("invalid date input does not schedule a long video", () => {
  assert.equal(isLongVideoScheduleDay(""), false);
  assert.equal(isLongVideoScheduleDay("not-a-date"), false);
  assert.equal(isLongVideoScheduleDay("2026-02-30"), false);
});
