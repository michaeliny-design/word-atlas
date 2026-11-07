import assert from "node:assert/strict";
import { test } from "node:test";
import { MEDIA, type Atlas, type WordRef } from "../atlas/types";
import { distractors, retuneSession, senses } from "./session";
import { defaultSettings, type ActiveSession, type Progress, type Step } from "./store";
import type { CardState } from "./srs";

const word = (id: string, text: string, zh: string, order: number, cefr = 2): WordRef => ({
  id,
  word: text,
  zh,
  ipa: "",
  cefr,
  topic: 0,
  media: 1,
  order,
});

const spring = word("spring", "spring", "n. 春天；弹簧 | n. 泉水", 0);
const words = [
  spring,
  word("fountain", "fountain", "n. 泉水", 1),
  word("sedan", "sedan", "n. 轿车", 2),
  word("car", "car", "n. 小汽车；轿车", 3),
  word("cloud", "cloud", "n. 云", 4),
  word("meadow", "meadow", "n. 草地", 5),
  word("winter", "winter", "n. 冬天", 6),
];
const atlas = { words } as unknown as Atlas;

test("splits a gloss into every sense segment", () => {
  assert.deepEqual([...senses("n. 春天；弹簧 | n. 泉水")].sort(), ["春天", "弹簧", "泉水"].sort());
  assert.deepEqual([...senses("v. 错过；未赶上 | v. 想念")], ["错过", "未赶上", "想念"]);
});

test("never offers a distractor that shares any meaning with the answer", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const ids = distractors(atlas, spring, "meaning", seed);
    assert.ok(!ids.includes("fountain"), `seed ${seed} offered 泉水 for spring`);
  }
});

test("never offers two distractors that share a meaning", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const ids = distractors(atlas, spring, "meaning", seed).filter((id) => id !== spring.id);
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const a = senses(words.find((w) => w.id === ids[i])!.zh);
        const b = senses(words.find((w) => w.id === ids[j])!.zh);
        assert.ok(![...a].some((x) => b.has(x)), `seed ${seed}: ${ids[i]} and ${ids[j]} share a meaning`);
      }
  }
});

const tw = (id: string, order: number): WordRef => ({ id, word: `w${id}`, zh: `词${id}`, ipa: "", cefr: 1, topic: 0, media: MEDIA.img, order });

const retuneWords = ["a", "b", "c", "d", "e"].map((id, i) => tw(id, i));

const retuneAtlas: Atlas = {
  id: "t",
  name: "t",
  kind: "open",
  count: retuneWords.length,
  examples: 0,
  illustrated: retuneWords.length,
  topics: [],
  cefr: ["A1"],
  words: retuneWords,
  byId: new Map(retuneWords.map((w) => [w.id, w])),
  entry: async () => {
    throw new Error("not needed in this test");
  },
  peek: () => undefined,
  img: () => null,
  audio: () => null,
};

const card: CardState = { due: 1, s: 4, d: 5, el: 0, sd: 1, ls: 0, reps: 3, lapses: 0, st: 2, seen: 3 };

const progress: Progress = {
  version: 2,
  datasetId: "word-atlas-open",
  cards: { a: card, b: card, c: card, d: card, e: card },
  bookmarks: [],
  days: {},
  typing: [],
  session: null,
  mistakes: [],
};

const sess = (index: number, steps: Step[]): ActiveSession => ({ id: "s1", started: 0, steps, index, graded: {}, newIds: [], reviewIds: [] });

test("turning spell off replaces the spell questions that are still unanswered", () => {
  const before = sess(1, [
    { id: "a", kind: "spell" },
    { id: "b", kind: "spell" },
    { id: "c", kind: "meaning", options: ["c", "d", "e", "a"] },
    { id: "d", kind: "intro" },
  ]);
  const after = retuneSession(before, retuneAtlas, progress, { ...defaultSettings, spell: false });
  assert.notEqual(after, before);
  // The already-answered step keeps its kind so the summary stays accurate.
  assert.equal(after.steps[0].kind, "spell");
  // The pending spell question is replaced with a non-spell quiz with real options.
  assert.notEqual(after.steps[1].kind, "spell");
  const step = after.steps[1] as { options?: string[] };
  assert.equal(step.options?.length, 4);
  assert.ok(step.options?.includes("b"));
  // Other steps are untouched.
  assert.deepEqual(after.steps[2], before.steps[2]);
  assert.deepEqual(after.steps[3], before.steps[3]);
});

test("keeps the session identical when spell is on or no spell question is left", () => {
  const steps: Step[] = [
    { id: "a", kind: "spell" },
    { id: "b", kind: "meaning", options: ["b", "c", "d", "e"] },
  ];
  const started = sess(0, steps);
  const withSpell = retuneSession(started, retuneAtlas, progress, { ...defaultSettings, spell: true });
  assert.equal(withSpell, started);
  assert.equal(withSpell.steps[0].kind, "spell");
  const done = retuneSession(sess(2, steps), retuneAtlas, progress, { ...defaultSettings, spell: false });
  assert.equal(done.steps[0].kind, "spell");
});
