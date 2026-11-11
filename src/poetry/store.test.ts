import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardState } from "../store/srs";

// Import while window is still undefined so the pagehide/visibility listeners stay
// off, then install the minimal globals flush()/write() need (same pattern as
// store/persistence.test.ts).
const { exportPoetryProgress, importPoetryProgress, poetryStore, resetPoetry } = await import("./store");

const map = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = { setTimeout: () => 0, clearTimeout: () => {} };
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
  setItem: (k: string, v: string) => map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
};

const KEY = "word-atlas:v2:poetry-tang";
const card = (reps: number, last = 0): CardState => ({ due: 1, s: 2, d: 5, el: 0, sd: 1, ls: 0, reps, lapses: 0, st: 2, seen: 1, last });

test("account switch: stash, clear, then merge back on re-login", () => {
  poetryStore.progress((p) => ({
    ...p,
    cards: { "p:0": card(3) },
    bookmarks: ["p:0"],
    days: { "2026-11-11": { n: 1, r: 1, c: 1, t: 5 } },
  }));
  const stash = exportPoetryProgress();
  assert.ok(map.has(KEY), "export flushes pending changes to storage");

  resetPoetry();
  assert.deepEqual(poetryStore.get().progress.cards, {});
  assert.deepEqual(poetryStore.get().progress.bookmarks, []);
  assert.ok((map.get(KEY) ?? "").includes('"cards":{}'), "the cleared state is persisted");

  assert.equal(importPoetryProgress(JSON.parse(stash)), true);
  const p = poetryStore.get().progress;
  assert.equal(p.cards["p:0"].reps, 3, "stashed card comes back");
  assert.deepEqual(p.bookmarks, ["p:0"], "stashed bookmark comes back");
  assert.ok(p.days["2026-11-11"], "stashed day stat comes back");
});

test("merging a stash prefers the deeper card and unions bookmarks", () => {
  poetryStore.progress((p) => ({ ...p, cards: { "p:0": card(5) }, bookmarks: ["p:0"] }));
  const stash = {
    version: 2,
    datasetId: "poetry-tang",
    cards: { "p:0": card(2), "p:9": card(7) },
    bookmarks: ["p:9"],
    days: {},
    typing: [],
    session: null,
    mistakes: [],
  };
  assert.equal(importPoetryProgress(stash), true);
  const p = poetryStore.get().progress;
  assert.equal(p.cards["p:0"].reps, 5, "deeper local card wins");
  assert.equal(p.cards["p:9"].reps, 7, "stash-only card is adopted");
  assert.deepEqual([...p.bookmarks].sort(), ["p:0", "p:9"], "bookmarks are unioned");
});

test("rejects foreign datasets, junk and empty stashes", () => {
  assert.equal(importPoetryProgress(null), false);
  assert.equal(importPoetryProgress({ version: 2, datasetId: "word-atlas-open", cards: { x: card(1) } }), false);
  assert.equal(importPoetryProgress({ version: 2, datasetId: "poetry-tang" }), false);
});
