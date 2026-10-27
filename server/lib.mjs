import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// 所有服务端数据都集中在这个目录（用户账号、JWT 密钥、每用户进度备份）。
// 迁移到公网服务器时，把整个项目目录拷过去、备份这个目录即可。
export const DATA_DIR = path.resolve(process.env.SERVER_DATA || "server-data");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const SECRET_FILE = path.join(DATA_DIR, "secret");
const PROGRESS_DIR = path.join(DATA_DIR, "progress");

const DAY = 24 * 60 * 60 * 1000;

/* ---------- atomic JSON file helpers ---------- */

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + crypto.randomBytes(4).toString("hex");
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/* ---------- users ---------- */

export function loadUsers() {
  const data = readJson(USERS_FILE, { users: [] });
  return Array.isArray(data.users) ? data.users : [];
}

export function saveUsers(users) {
  atomicWrite(USERS_FILE, JSON.stringify({ users }, null, 2));
}

export function findUser(users, username) {
  const want = String(username || "").toLowerCase();
  return users.find((u) => u.username === want) || null;
}

export function validateUsername(username) {
  return /^[a-z0-9_-]{3,24}$/.test(String(username || "").toLowerCase());
}

export function validatePassword(password) {
  const p = String(password || "");
  return p.length >= 6 && p.length <= 128;
}

const hashPassword = (password, salt) =>
  crypto.scryptSync(String(password), salt, 64).toString("hex");

export function hashForNewUser(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return { salt, hash: hashPassword(password, salt) };
}

/** timingSafeEqual 包装：长度不等直接 false。 */
function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a), "hex");
  const bufB = Buffer.from(String(b), "hex");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function verifyPassword(user, password) {
  return safeEqualHex(user.pass.hash, hashPassword(password, user.pass.salt));
}

export function setPassword(users, user, password) {
  user.pass = hashForNewUser(password);
  user.tokenVersion = (user.tokenVersion || 0) + 1; // 旧 token 全部失效，强制重新登录
  saveUsers(users);
}

export function createUser({ username, password, isAdmin }) {
  const users = loadUsers();
  const name = String(username || "").toLowerCase();
  if (!validateUsername(name)) throw new Error("用户名需为 3–24 位小写字母、数字、_ 或 -");
  if (!validatePassword(password)) throw new Error("密码至少 6 位");
  if (findUser(users, name)) throw new Error("用户名已存在");
  const user = {
    id: crypto.randomUUID(),
    username: name,
    pass: hashForNewUser(password),
    isAdmin: !!isAdmin,
    tokenVersion: 0,
    createdAt: Date.now(),
    lastLoginAt: null,
    lastSyncAt: null,
  };
  users.push(user);
  saveUsers(users);
  return user;
}

export function publicUser(user) {
  return { id: user.id, username: user.username, isAdmin: !!user.isAdmin };
}

/* ---------- JWT (HS256, zero-dependency) ---------- */

function loadSecret() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(SECRET_FILE)) {
    atomicWrite(SECRET_FILE, crypto.randomBytes(48).toString("hex"));
  }
  return fs.readFileSync(SECRET_FILE, "utf8").trim();
}
const SECRET = loadSecret();

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const TOKEN_TTL = 30 * DAY / 1000; // 秒

export function makeToken(user) {
  const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(
    JSON.stringify({ uid: user.id, v: user.tokenVersion || 0, iat: now, exp: now + TOKEN_TTL }),
  );
  const sig = b64u(crypto.createHmac("sha256", SECRET).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

/** 校验签名、有效期、用户仍存在且 tokenVersion 一致。 */
export function verifyToken(token, users) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expect = crypto.createHmac("sha256", SECRET).update(`${header}.${payload}`).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims.uid !== "string") return null;
  if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) return null;
  const user = users.find((u) => u.id === claims.uid);
  if (!user) return null;
  if ((user.tokenVersion || 0) !== claims.v) return null; // 改密后旧 token 失效
  return user;
}

/* ---------- per-user progress storage ---------- */

function progressFile(userId) {
  return path.join(PROGRESS_DIR, `${userId}.json`);
}

const MAX_PROGRESS_BYTES = 8 * 1024 * 1024;

/** 服务端只做最小校验：格式是词光备份 v2，体积不超限。 */
export function validateProgressPayload(payload, rawBytes) {
  if (rawBytes > MAX_PROGRESS_BYTES) return "进度数据超过 8 MB 上限";
  if (!payload || typeof payload !== "object") return "进度格式错误";
  if (payload.app !== "word-atlas" || payload.version !== 2) return "不是词光的备份格式";
  const p = payload.progress;
  if (!p || typeof p !== "object" || typeof p.datasetId !== "string") return "进度格式错误";
  return null; // null = 通过
}

export function readProgress(userId) {
  const data = readJson(progressFile(userId), null);
  if (!data || typeof data.updatedAt !== "number" || !("payload" in data)) return null;
  return { payload: data.payload, updatedAt: data.updatedAt };
}

export function writeProgress(userId, payload) {
  const updatedAt = Date.now();
  atomicWrite(progressFile(userId), JSON.stringify({ updatedAt, payload }));
  const users = loadUsers();
  const user = users.find((u) => u.id === userId);
  if (user) {
    user.lastSyncAt = updatedAt;
    saveUsers(users);
  }
  return updatedAt;
}

export function deleteProgress(userId) {
  const file = progressFile(userId);
  if (fs.existsSync(file)) fs.rmSync(file);
}

/* ---------- admin stats（从进度备份里提取使用情况） ---------- */

function streakOf(days) {
  const keys = Object.keys(days)
    .filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && (days[k].r || 0) > 0)
    .sort()
    .reverse();
  if (!keys.length) return 0;
  const today = new Date();
  const fmt = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  let cursor = new Date(today);
  if (keys[0] !== fmt(cursor)) {
    cursor.setDate(cursor.getDate() - 1);
    if (keys[0] !== fmt(cursor)) return 0; // 昨天今天都没学，连续中断
  }
  let streak = 0;
  for (const k of keys) {
    if (k === fmt(cursor)) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    } else break;
  }
  return streak;
}

export function statsOf(user) {
  const base = {
    cards: 0,
    reviews: 0,
    streak: 0,
    lastActive: null,
  };
  const stored = readProgress(user.id);
  if (!stored) return base;
  try {
    const p = stored.payload.progress;
    base.cards = p && typeof p.cards === "object" ? Object.keys(p.cards).length : 0;
    if (p && typeof p.days === "object") {
      const days = p.days;
      for (const k of Object.keys(days)) {
        const d = days[k];
        if (d && typeof d === "object") {
          base.reviews += Number(d.r) || 0;
          if ((Number(d.r) || 0) > 0 && (!base.lastActive || k > base.lastActive)) base.lastActive = k;
        }
      }
      base.streak = streakOf(days);
    }
  } catch {
    /* 损坏的备份不影响列表 */
  }
  return base;
}

/* ---------- login rate limiting ---------- */

const attempts = new Map(); // key -> {count, until}
const WINDOW = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

export function checkRateLimit(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (rec && rec.until > now && rec.count >= MAX_ATTEMPTS) return false;
  if (!rec || rec.until <= now) attempts.set(key, { count: 0, until: now + WINDOW });
  return true;
}

export function recordFailure(key) {
  const rec = attempts.get(key);
  if (rec) rec.count += 1;
  if (attempts.size > 1000) {
    const now = Date.now();
    for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
  }
}
