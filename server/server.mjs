import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {
  checkRateLimit,
  createUser,
  deleteProgress,
  findUser,
  loadUsers,
  makeToken,
  publicUser,
  readProgress,
  recordFailure,
  saveUsers,
  setPassword,
  statsOf,
  validatePassword,
  validateProgressPayload,
  verifyPassword,
  verifyToken,
  writeProgress,
} from "./lib.mjs";

/*
 * 词光本地同步服务（零 npm 依赖）。
 *
 * 生产：node server/server.mjs             → http://0.0.0.0:5188（托管 dist + API）
 * 开发：PORT=5100 node server/server.mjs   → 只提供 API，配合 npm run dev 的代理
 *
 * 可用环境变量：PORT / HOST / DIST_DIR / ATLAS_BASE / SERVER_DATA
 * 迁移公网：把整个目录拷到服务器，node server/server.mjs 即可；建议前面挂 nginx 做 HTTPS。
 */

const PORT = Number(process.env.PORT || 5188);
const HOST = process.env.HOST || "0.0.0.0";
const DIST = path.resolve(process.env.DIST_DIR || "dist");
const BASE = process.env.ATLAS_BASE || "/";

const MAX_BODY = 8 * 1024 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

/* ---------- helpers ---------- */

function send(res, status, body) {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({ json: null, bytes: 0 });
      const buf = Buffer.concat(chunks);
      try {
        resolve({ json: JSON.parse(buf.toString("utf8")), bytes: buf.length });
      } catch {
        reject(Object.assign(new Error("请求体不是有效 JSON"), { status: 400 }));
      }
    });
    req.on("error", (e) => reject(e));
  });
}

function authUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  return verifyToken(token, loadUsers());
}

/* ---------- API ---------- */

async function handleApi(req, res, pathname) {
  const route = pathname.replace(/\/+$/, "") || "/";
  const method = req.method;

  if (method === "POST" && route === "/api/login") {
    const { json } = await readBody(req);
    const username = String(json?.username || "");
    const password = String(json?.password || "");
    const key = `${username.toLowerCase()}|${req.socket.remoteAddress || "?"}`;
    if (!checkRateLimit(key)) {
      res.setHeader("Retry-After", "300");
      return send(res, 429, { error: "尝试次数过多，请 15 分钟后再试" });
    }
    const users = loadUsers();
    const user = findUser(users, username);
    if (!user || !verifyPassword(user, password)) {
      recordFailure(key);
      return send(res, 401, { error: "用户名或密码不正确" });
    }
    user.lastLoginAt = Date.now();
    saveUsers(users);
    return send(res, 200, { token: makeToken(user), user: publicUser(user) });
  }

  // 以下接口都需要登录
  const user = authUser(req);
  if (!user) return send(res, 401, { error: "请先登录" });

  if (method === "GET" && route === "/api/me") {
    return send(res, 200, { user: publicUser(user) });
  }

  if (route === "/api/progress") {
    if (method === "GET") {
      const stored = readProgress(user.id);
      return send(res, 200, stored ? { progress: stored.payload, updatedAt: stored.updatedAt } : { progress: null, updatedAt: null });
    }
    if (method === "PUT") {
      const { json, bytes } = await readBody(req);
      const problem = validateProgressPayload(json, bytes);
      if (problem) return send(res, 400, { error: problem });
      // 乐观并发：普通推送带上客户端最后见过的云端版本（X-If-Unseen-Since）。
      // 云端已有更新版本时拒绝覆盖（409）并附上现有数据，客户端合并后重推；
      // X-Force: 1 用于合并后的重推，以及播种/恢复等有意覆盖的场景。
      const force = req.headers["x-force"] === "1";
      const since = Number(req.headers["x-if-unseen-since"] || 0);
      const stored = readProgress(user.id);
      if (!force && stored && stored.updatedAt > since) {
        return send(res, 409, { error: "云端有更新的进度", updatedAt: stored.updatedAt, progress: stored.payload });
      }
      const updatedAt = writeProgress(user.id, json);
      return send(res, 200, { updatedAt });
    }
    return send(res, 405, { error: "Method not allowed" });
  }

  if (route.startsWith("/api/admin/")) {
    if (!user.isAdmin) return send(res, 403, { error: "需要管理员权限" });

    if (method === "GET" && route === "/api/admin/users") {
      const users = loadUsers();
      return send(res, 200, {
        users: users.map((u) => {
          const stats = statsOf(u);
          return {
            ...publicUser(u),
            createdAt: u.createdAt,
            lastLoginAt: u.lastLoginAt,
            lastSyncAt: u.lastSyncAt,
            stats,
          };
        }),
      });
    }

    if (method === "POST" && route === "/api/admin/users") {
      const { json } = await readBody(req);
      try {
        const created = createUser({ username: json?.username, password: json?.password, isAdmin: json?.isAdmin });
        return send(res, 200, { user: publicUser(created) });
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }

    const pwMatch = route.match(/^\/api\/admin\/users\/([^/]+)\/password$/);
    if (method === "POST" && pwMatch) {
      const { json } = await readBody(req);
      if (!validatePassword(json?.password)) return send(res, 400, { error: "密码至少 6 位" });
      const users = loadUsers();
      const target = users.find((u) => u.id === pwMatch[1]);
      if (!target) return send(res, 404, { error: "用户不存在" });
      setPassword(users, target, String(json.password));
      return send(res, 200, { ok: true });
    }

    const delMatch = route.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (method === "DELETE" && delMatch) {
      const users = loadUsers();
      const target = users.find((u) => u.id === delMatch[1]);
      if (!target) return send(res, 404, { error: "用户不存在" });
      if (target.id === user.id) return send(res, 400, { error: "不能删除自己" });
      const next = users.filter((u) => u.id !== target.id);
      saveUsers(next);
      deleteProgress(target.id);
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: "Not found" });
  }

  return send(res, 404, { error: "Not found" });
}

/* ---------- static files ---------- */

function serveFile(req, res, file, extraHeaders = {}) {
  const stat = fs.statSync(file);
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", ...extraHeaders };

  const range = req.headers.range;
  if (range) {
    const m = range.match(/^bytes=(\d+)-(\d*)$/);
    const start = m ? Number(m[1]) : -1;
    const end = m && m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
    if (start < 0 || start > end || start >= stat.size) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

function serveStatic(req, res, pathname) {
  if (!fs.existsSync(DIST)) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("dist/ 不存在，请先运行 npm run build");
    return;
  }
  let p = decodeURIComponent(pathname);
  const basePrefix = BASE === "/" ? "/" : BASE.replace(/\/$/, "") + "/";
  if (basePrefix !== "/" && p.startsWith(basePrefix)) p = "/" + p.slice(basePrefix.length);
  if (p === "/" || p === "") p = "/index.html";

  const root = path.resolve(DIST);
  const file = path.normalize(path.join(root, p));
  // 防路径穿越：解析后的路径必须仍在 dist 内
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403).end();
    return;
  }

  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    const isHashed = p.startsWith("/assets/");
    const headers = isHashed
      ? { "Cache-Control": "public, max-age=31536000, immutable" }
      : { "Cache-Control": "public, max-age=86400" };
    if (p === "/index.html" || p === "/sw.js" || p === "/atlas/index.json" || p.startsWith("/atlas/entries/"))
      headers["Cache-Control"] = "no-cache";
    serveFile(req, res, file, headers);
    return;
  }

  // SPA 回退：无扩展名的路径回 index.html（前端 hash 路由）；带扩展名的按 404 处理
  const lastSegment = p.split("/").pop() || "";
  if (!lastSegment.includes(".")) {
    const index = path.join(root, "index.html");
    if (fs.existsSync(index)) {
      serveFile(req, res, index, { "Cache-Control": "no-cache" });
      return;
    }
  }
  res.writeHead(404).end();
}

/* ---------- server ---------- */

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || "/").split("?")[0];
  try {
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: e.message || "服务器错误" });
    else res.destroy();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`词光同步服务已启动`);
  console.log(`  地址:   http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}${BASE === "/" ? "" : BASE}`);
  console.log(`  静态:   ${DIST}`);
  if (!fs.existsSync(DIST)) console.log(`  提示:   dist/ 不存在，先运行 npm run build`);
  console.log(`  账号管理: node server/cli.mjs list`);
});
