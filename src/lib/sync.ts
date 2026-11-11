/**
 * 云端同步：登录态管理 + 进度推拉。
 *
 * 同步模型（避免跨设备时钟偏差）：
 * - dirtyLocal：本机是否有未推送的进度变化（布尔，存在 localStorage）
 * - cloudSeenAt：已知的云端版本号（服务端时钟，来自 GET/PUT 响应）
 * - 拉取：云端版本 > cloudSeenAt 且本机干净（或本机从未学过任何内容）→ 采纳云端
 * - 推送：任何进度变化后防抖 8s 推送；离开页面前立即推。
 *   推送带 X-If-Unseen-Since 版本号，若云端已被其他设备更新（409），
 *   两边进度按单词合并（学得更深的版本胜出）后强制重推，避免互相覆盖
 * - 冲突：合并前的云端版本存为可下载的冲突备份
 */
import { exportPoetryProgress, importPoetryProgress, resetPoetry } from "../poetry/store";
import { exportBackup, flush, importBackup, mergeProgress, resetProgress, sanitizeProgress, store, type Progress } from "../store/store";
import { toast } from "../ui/Toast";

export type AuthUser = { id: string; username: string; isAdmin: boolean };
export type SyncState = {
  user: AuthUser | null;
  online: boolean;
  syncing: boolean;
  lastSynced: number; // epoch ms，0 = 从未
  conflict: { at: string } | null;
};

export class ApiError extends Error {}

const AUTH_KEY = "word-atlas:auth";
const DIRTY_KEY = "word-atlas:sync:dirty";
const SEEN_KEY = "word-atlas:sync:seen";
const CONFLICT_KEY = "word-atlas:sync:conflict";
const OWNER_KEY = "word-atlas:sync:owner";
const stashKey = (uid: string) => `word-atlas:sync:stash:${uid}`;
const poetryStashKey = (uid: string) => `word-atlas:sync:poetry-stash:${uid}`;

let token: string | null = null;
let user: AuthUser | null = null;
let online = false;
let syncing = false;
let pushing = false;
let errorToasted = false;
let dirtyLocal = false;
let cloudSeenAt = 0;
let adoptGuardUntil = 0;
let pushTimer: number | undefined;

const listeners = new Set<() => void>();

function readConflict(): { at: string; payload: unknown } | null {
  try {
    return JSON.parse(localStorage.getItem(CONFLICT_KEY) || "null");
  } catch {
    return null;
  }
}

let snapshot: SyncState = makeSnapshot();
function makeSnapshot(): SyncState {
  const conflict = readConflict();
  return { user, online, syncing, lastSynced: cloudSeenAt, conflict: conflict ? { at: conflict.at } : null };
}
function emit() {
  snapshot = makeSnapshot();
  listeners.forEach((l) => l());
}

export function subscribeSync(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
export function getSyncSnapshot(): SyncState {
  return snapshot;
}

function persistSyncState() {
  try {
    if (dirtyLocal) localStorage.setItem(DIRTY_KEY, "1");
    else localStorage.removeItem(DIRTY_KEY);
    localStorage.setItem(SEEN_KEY, String(cloudSeenAt));
  } catch {
    /* 隐私模式下尽力而为 */
  }
}

/* ---------- 本机进度归属 ---------- */

function readOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function writeOwner(uid: string) {
  try {
    localStorage.setItem(OWNER_KEY, uid);
  } catch {
    /* ignore */
  }
}

/** 未同步的本机数据寄存给原用户，其下次登录时自动合并回来。 */
function saveStash(uid: string) {
  try {
    localStorage.setItem(stashKey(uid), exportBackup());
  } catch {
    /* 存不下就放弃寄存 */
  }
}

/** 诗词进度不上云，本机数据全部算未同步，换账号时无条件寄存。 */
function savePoetryStash(uid: string) {
  try {
    localStorage.setItem(poetryStashKey(uid), exportPoetryProgress());
  } catch {
    /* 存不下就放弃寄存 */
  }
}

/** 合并该用户上次在本机切换账号前留下的诗词进度。 */
function restorePoetryStash(uid: string) {
  let raw: unknown;
  try {
    const text = localStorage.getItem(poetryStashKey(uid));
    if (!text) return;
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const merged = raw === null ? false : importPoetryProgress(raw);
  try {
    localStorage.removeItem(poetryStashKey(uid));
  } catch {
    /* ignore */
  }
  if (merged) toast("已合并你上次在本机的诗词进度", "ok");
}

/**
 * 同一浏览器换账号登录时，本机进度仍属于上个用户：直接沿用会把 A 的
 * 记录推到 B 的云端（或把 B 的残留合并进 A），必须先清空本机再同步。
 * 首次登录（无归属）不清，游客预学的进度仍可带入账号。
 */
function resetLocalFor(uid: string) {
  const prev = readOwner();
  if (prev && prev !== uid) {
    if (dirtyLocal) saveStash(prev);
    savePoetryStash(prev);
    resetProgress();
    resetPoetry();
    dirtyLocal = false;
    cloudSeenAt = 0;
    try {
      localStorage.removeItem(DIRTY_KEY);
      localStorage.removeItem(SEEN_KEY);
      localStorage.removeItem(CONFLICT_KEY);
    } catch {
      /* ignore */
    }
  }
  writeOwner(uid);
}

/** 合并该用户上次在本机退出前没同步成功的进度。 */
async function restoreStash(uid: string) {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(stashKey(uid));
  } catch {
    raw = null;
  }
  if (raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (parsed === null) {
      try {
        localStorage.removeItem(stashKey(uid));
      } catch {
        /* ignore */
      }
    } else if (await adoptMerged(parsed)) {
      try {
        localStorage.removeItem(stashKey(uid));
      } catch {
        /* ignore */
      }
      toast("已合并你上次退出前未同步的本机进度", "ok");
    }
  }
  restorePoetryStash(uid);
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) {
    clearAuth();
    throw new ApiError("登录已过期，请重新登录");
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j && typeof j.error === "string") msg = j.error;
    } catch {
      /* 非 JSON 错误体 */
    }
    throw new ApiError(msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function clearAuth() {
  token = null;
  user = null;
  online = false;
  try {
    localStorage.removeItem(AUTH_KEY);
  } catch {
    /* ignore */
  }
  emit();
}

/* ---------- 推送 / 拉取 ---------- */

/**
 * 本机从未学过任何东西（新设备/新浏览器：只有引导默认值）。
 * 这种情况即使 dirtyLocal=true 也不算冲突方，登录时直接采纳云端，
 * 避免空进度覆盖真实学习记录。
 */
function localProgressTrivial(): boolean {
  const p = store.get().progress;
  return (
    Object.keys(p.cards).length === 0 &&
    p.bookmarks.length === 0 &&
    Object.keys(p.days).length === 0 &&
    p.typing.length === 0
  );
}

function saveConflictBackup(payload: unknown) {
  if (!payload) return;
  try {
    localStorage.setItem(CONFLICT_KEY, JSON.stringify({ at: new Date().toISOString(), payload }));
  } catch {
    /* 存不下就放弃快照，本机数据不受影响 */
  }
}

/**
 * 把云端进度合并进本机（规则见 mergeProgress）。返回 null 表示云端数据
 * 不属于当前词库，无法合并。
 */
function mergeCloudIntoLocal(cloudBackup: unknown): Progress | null {
  const id = store.get().progress.datasetId;
  const obj = cloudBackup as { progress?: unknown } | null;
  const raw = obj && typeof obj === "object" ? obj.progress : null;
  if (!raw || typeof raw !== "object") return null;
  const cloudRaw = raw as { datasetId?: unknown };
  if (cloudRaw.datasetId !== id) return null;
  return mergeProgress(store.get().progress, sanitizeProgress(cloudRaw, id));
}

/** 导入合并结果（保留本机设置，触发推送）。 */
async function adoptMerged(cloudBackup: unknown): Promise<boolean> {
  const merged = mergeCloudIntoLocal(cloudBackup);
  if (!merged) return false;
  const r = importBackup(
    JSON.stringify({
      app: "word-atlas",
      version: 2,
      exported: new Date().toISOString(),
      progress: { ...merged, session: null },
      settings: store.get().settings,
    }),
  );
  return r.ok;
}

/** 云端版本与本机冲突时的统一处理：存快照 → 合并（或保留本机）→ 强制重推。 */
async function resolveAgainstCloud(cloudBackup: unknown, cloudAt: number) {
  saveConflictBackup(cloudBackup);
  const merged = await adoptMerged(cloudBackup);
  if (merged) toast("已合并云端与本机的新进度（云端原版本存为备份）");
  else toast("云端与本机进度来自不同词库，已保留本机版本（云端版本存为备份）", "warn");
  void cloudAt;
  await putProgress(true);
  emit();
}

async function putProgress(force: boolean) {
  if (!token) return;
  flush();
  const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  if (force) headers["X-Force"] = "1";
  else headers["X-If-Unseen-Since"] = String(cloudSeenAt);
  const res = await fetch("/api/progress", { method: "PUT", headers, body: exportBackup() });
  if (res.status === 401) {
    clearAuth();
    throw new ApiError("登录已过期，请重新登录");
  }
  if (res.status === 409) {
    const conflictData = (await res.json().catch(() => null)) as { progress?: unknown; updatedAt?: number } | null;
    if (!conflictData?.progress) throw new ApiError("云端有更新的进度，稍后会自动重试");
    if (localProgressTrivial()) {
      await adopt(conflictData.progress, conflictData.updatedAt ?? Date.now());
      return;
    }
    await resolveAgainstCloud(conflictData.progress, conflictData.updatedAt ?? Date.now());
    return;
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      if (errBody && typeof errBody.error === "string") msg = errBody.error;
    } catch {
      /* 非 JSON 错误体 */
    }
    throw new ApiError(msg);
  }
  const okData = (await res.json()) as { updatedAt?: number };
  cloudSeenAt = okData.updatedAt || Date.now();
  dirtyLocal = false;
  online = true;
  errorToasted = false;
  persistSyncState();
  emit();
}

async function pushNow() {
  if (!token || pushing) return;
  pushing = true;
  try {
    await putProgress(false);
  } finally {
    pushing = false;
  }
}

async function adopt(payload: unknown, cloudAt: number) {
  const r = importBackup(JSON.stringify(payload));
  if (!r.ok) {
    toast(`云端进度无法导入：${r.error}`, "warn");
    return;
  }
  // 导入会触发 store 变化 → 订阅回声；保护期内不标记脏、不回推
  adoptGuardUntil = Date.now() + 15000;
  dirtyLocal = false;
  cloudSeenAt = cloudAt;
  persistSyncState();
  emit();
}

async function reconcile() {
  if (!token || syncing) return;
  syncing = true;
  emit();
  try {
    const cloud = await api<{ progress: unknown; updatedAt: number | null }>("/api/progress");
    online = true;
    errorToasted = false;
    const cloudAt = cloud.updatedAt ?? 0;
    if (!cloud.progress) {
      // 云端还没有数据：把本机进度作为初始版本推上去
      await pushNow();
      return;
    }
    if (cloudAt <= cloudSeenAt) {
      // 云端没有比已知更新的版本；本机有未推送变化就推
      if (dirtyLocal) await pushNow();
      return;
    }
    if (!dirtyLocal || localProgressTrivial()) {
      await adopt(cloud.progress, cloudAt);
      return;
    }
    // 双方都有新变化：合并两边进度（云端原版本存为可下载的冲突备份）
    await resolveAgainstCloud(cloud.progress, cloudAt);
  } catch {
    online = false;
    emit();
    if (!errorToasted) {
      errorToasted = true;
      toast("云端同步失败，稍后会自动重试", "warn");
    }
  } finally {
    syncing = false;
    emit();
  }
}

function onStoreChange() {
  if (Date.now() < adoptGuardUntil) return;
  dirtyLocal = true;
  try {
    localStorage.setItem(DIRTY_KEY, "1");
  } catch {
    /* ignore */
  }
  if (!token) return;
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    if (dirtyLocal) void pushNow().catch(() => undefined);
  }, 8000);
}

function saveBeforeLeave() {
  if (token && dirtyLocal) void pushNow().catch(() => undefined);
}

async function maybePull() {
  if (!token || syncing || dirtyLocal) return;
  await reconcile();
}

/* ---------- 对外 API ---------- */

export function initSync() {
  try {
    const saved = JSON.parse(localStorage.getItem(AUTH_KEY) || "null");
    if (saved && typeof saved.token === "string" && saved.user) {
      token = saved.token;
      user = saved.user;
    }
  } catch {
    /* 损坏的登录态当作未登录 */
  }
  try {
    dirtyLocal = localStorage.getItem(DIRTY_KEY) === "1";
    cloudSeenAt = Number(localStorage.getItem(SEEN_KEY) || 0) || 0;
  } catch {
    /* ignore */
  }
  if (token) {
    api("/api/me")
      .then(async () => {
        online = true;
        if (user) resetLocalFor(user.id);
        emit();
        if (user) await restoreStash(user.id);
        void reconcile();
      })
      .catch(() => {
        // 网络不可达保持离线；token 过期会在下次请求 401 时清除
        online = false;
        emit();
      });
  }
  store.subscribe(onStoreChange);
  window.addEventListener("pagehide", saveBeforeLeave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveBeforeLeave();
    else void maybePull();
  });
  window.setInterval(() => void maybePull(), 15 * 60 * 1000);
}

export async function login(username: string, password: string): Promise<void> {
  const data = await api<{ token: string; user: AuthUser }>("/api/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  token = data.token;
  user = data.user;
  online = true;
  errorToasted = false;
  try {
    localStorage.setItem(AUTH_KEY, JSON.stringify({ token, user }));
  } catch {
    /* ignore */
  }
  resetLocalFor(data.user.id);
  emit();
  await restoreStash(data.user.id);
  await reconcile();
}

export async function logout() {
  const uid = user?.id;
  if (token && uid && dirtyLocal) {
    // 退出前把未同步的进度推上去；推不上去就寄存到本机，下次登录自动合并
    try {
      await pushNow();
    } catch {
      saveStash(uid);
    }
  }
  clearAuth();
  toast("已退出登录，本机进度保留");
}

export function syncNow() {
  return reconcile();
}

export function downloadConflict() {
  const c = readConflict();
  if (!c) return;
  const blob = new Blob([JSON.stringify(c.payload, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `word-atlas-conflict-${String(c.at).slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function dismissConflict() {
  try {
    localStorage.removeItem(CONFLICT_KEY);
  } catch {
    /* ignore */
  }
  emit();
}

/* ---------- 管理员接口 ---------- */

export type AdminUser = {
  id: string;
  username: string;
  isAdmin: boolean;
  createdAt: number;
  lastLoginAt: number | null;
  lastSyncAt: number | null;
  stats: { cards: number; reviews: number; streak: number; lastActive: string | null };
};

export async function adminListUsers(): Promise<AdminUser[]> {
  const r = await api<{ users: AdminUser[] }>("/api/admin/users");
  return r.users;
}

export async function adminCreateUser(username: string, password: string, isAdmin: boolean): Promise<void> {
  await api("/api/admin/users", { method: "POST", body: JSON.stringify({ username, password, isAdmin }) });
}

export async function adminSetPassword(id: string, password: string): Promise<void> {
  await api(`/api/admin/users/${encodeURIComponent(id)}/password`, { method: "POST", body: JSON.stringify({ password }) });
}

export async function adminRemoveUser(id: string): Promise<void> {
  await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
}
