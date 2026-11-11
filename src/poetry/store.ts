import { useSyncExternalStore } from "react";
import { emptyProgress, mergeProgress, read, sanitizeProgress, write, type Progress } from "../store/store";
import type { PoetrySession } from "./quiz";

/**
 * Poetry keeps its own progress next to the word store instead of switching its dataset,
 * so the word pages (Today, Me, backups) never see poetry cards. Cards are keyed by
 * couplet id; FSRS settings such as retention are shared with the word store.
 */
export const POETRY_ID = "poetry-tang";
const PROGRESS_KEY = `word-atlas:v2:${POETRY_ID}`;
const PREFS_KEY = "word-atlas:poetry:prefs";

export interface PoetryPrefs {
  pinyin: boolean;
  /** New poems per day. */
  dailyNew: number;
  /** Read aloud at a slower pace. */
  slow: boolean;
}

export const defaultPrefs: PoetryPrefs = { pinyin: true, dailyNew: 2, slow: false };

export function sanitizePrefs(v: unknown): PoetryPrefs {
  const out = { ...defaultPrefs };
  if (!v || typeof v !== "object") return out;
  const p = v as Record<string, unknown>;
  if (typeof p.pinyin === "boolean") out.pinyin = p.pinyin;
  if (typeof p.slow === "boolean") out.slow = p.slow;
  if (typeof p.dailyNew === "number" && Number.isFinite(p.dailyNew) && p.dailyNew >= 0 && p.dailyNew <= 20) out.dailyNew = Math.round(p.dailyNew);
  return out;
}

interface State {
  progress: Progress;
  prefs: PoetryPrefs;
  /** The running study session. Kept in memory only: answered cards are already saved in `progress`. */
  session: PoetrySession | null;
}

let state: State = {
  progress: sanitizeProgress(read(PROGRESS_KEY), POETRY_ID),
  prefs: sanitizePrefs(read(PREFS_KEY)),
  session: null,
};
const listeners = new Set<() => void>();
let saveTimer: number | undefined;
let dirty = false;

function emit() {
  listeners.forEach((l) => l());
}

export function flushPoetry() {
  window.clearTimeout(saveTimer);
  if (!dirty) return;
  dirty = false;
  write(PROGRESS_KEY, state.progress);
  write(PREFS_KEY, state.prefs);
}

function scheduleSave() {
  dirty = true;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushPoetry, 250);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPoetry);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushPoetry());
}

export const poetryStore = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  progress(fn: (p: Progress) => Progress) {
    state = { ...state, progress: fn(state.progress) };
    emit();
    scheduleSave();
  },
  session(fn: (s: PoetrySession | null) => PoetrySession | null) {
    state = { ...state, session: fn(state.session) };
    emit();
  },
  prefs(patch: Partial<PoetryPrefs>) {
    state = { ...state, prefs: sanitizePrefs({ ...state.prefs, ...patch }) };
    emit();
    scheduleSave();
  },
};

export function usePoetryStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(poetryStore.subscribe, () => select(state), () => select(state));
}

export function togglePoemBookmark(id: string) {
  poetryStore.progress((p) => ({
    ...p,
    bookmarks: p.bookmarks.includes(id) ? p.bookmarks.filter((x) => x !== id) : [id, ...p.bookmarks],
  }));
}

/* ---------- 账号切换：诗词进度寄存 ---------- */

/**
 * 诗词进度只存本机、不上云。同一浏览器换账号登录时必须先寄存再清空
 * （键是固定的，不随账号变化），原用户下次登录时自动合并回来。
 */

/** 当前诗词进度的寄存快照（session 只存在内存，不寄存）。 */
export function exportPoetryProgress(): string {
  flushPoetry();
  return JSON.stringify({ ...state.progress, session: null });
}

/** 把寄存的诗词进度合并回本机，返回寄存里是否有实际学习内容。 */
export function importPoetryProgress(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as { datasetId?: unknown };
  if (obj.datasetId !== POETRY_ID) return false;
  const stash = sanitizeProgress(obj, POETRY_ID);
  if (!Object.keys(stash.cards).length && !stash.bookmarks.length && !Object.keys(stash.days).length) return false;
  window.clearTimeout(saveTimer);
  state = { ...state, progress: mergeProgress(state.progress, stash), session: null };
  dirty = true;
  flushPoetry();
  emit();
  return true;
}

/** 账号切换时清空本机诗词进度（清空前已由调用方寄存给原用户）。 */
export function resetPoetry() {
  window.clearTimeout(saveTimer);
  state = { ...state, progress: emptyProgress(POETRY_ID), session: null };
  dirty = true;
  flushPoetry();
  emit();
}
