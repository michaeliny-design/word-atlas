import assert from "node:assert/strict";
import { test } from "node:test";
import { shuffle } from "./text";

test("shuffle spreads the first item evenly across positions", () => {
  const positions = [0, 0, 0, 0];
  const seeds = 40_000;
  for (let seed = 1; seed <= seeds; seed++) {
    const out = shuffle(["a", "b", "c", "d"], seed);
    positions[out.indexOf("a")]++;
  }
  for (const [i, n] of positions.entries()) {
    const share = n / seeds;
    assert.ok(Math.abs(share - 0.25) < 0.0125, `position ${i + 1} got ${(share * 100).toFixed(1)}%`);
  }
});

test("a review session of consecutive seeds does not pin the answer to one slot", () => {
  // buildSession seeds each question with Date.now() + index, so one review is 120 consecutive integers.
  const sessions = 2000;
  const perSession = 120;
  const totals = [0, 0, 0, 0];
  let worst = 0;
  for (let s = 0; s < sessions; s++) {
    const base = 1_790_000_000_000 + s * 7_919_123;
    const counts = [0, 0, 0, 0];
    for (let k = 0; k < perSession; k++) {
      const position = shuffle(["answer", "b", "c", "d"], base + k).indexOf("answer");
      counts[position]++;
      totals[position]++;
    }
    worst = Math.max(worst, ...counts);
  }
  // The old LCG put all 120 answers on key D in some sessions; a fair draw peaks near 30 of 120.
  assert.ok(worst < 60, `one slot took ${worst} of ${perSession} answers in a single session`);
  const all = sessions * perSession;
  for (const [i, n] of totals.entries()) {
    const share = n / all;
    assert.ok(Math.abs(share - 0.25) < 0.01, `position ${i + 1} got ${(share * 100).toFixed(1)}%`);
  }
});
