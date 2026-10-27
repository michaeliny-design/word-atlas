const BASE = process.env.TEST_BASE || "http://localhost:5188";
// 测试账号密码从环境变量注入，避免真实凭据进入仓库：
//   $env:ADMIN_PASS="..."; $env:AMY_PASS="..."; node server/api-test.mjs
const ADMIN_PASS = process.env.ADMIN_PASS || "";
const AMY_PASS = process.env.AMY_PASS || "";
if (!ADMIN_PASS || !AMY_PASS) {
  console.error("需要环境变量 ADMIN_PASS 和 AMY_PASS");
  process.exit(1);
}
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`PASS ${name} ${extra}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

// 1. 静态首页
const home = await fetch(BASE + "/");
ok("首页", home.status === 200 && (await home.text()).includes("词光"));

// 2. 登录错误密码
const bad = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "micha", password: "wrong!" }) });
ok("错误密码 401", bad.status === 401);

// 3. 管理员登录
const login = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "micha", password: ADMIN_PASS }) });
const admin = await login.json();
ok("管理员登录", login.status === 200 && admin.user.isAdmin === true && typeof admin.token === "string");
const H = { "Content-Type": "application/json", Authorization: "Bearer " + admin.token };

// 4. 未登录访问被拒
const noAuth = await fetch(BASE + "/api/progress");
ok("未登录 401", noAuth.status === 401);

// 5. 普通用户登录
const login2 = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "amy", password: AMY_PASS }) });
const amy = (await login2.json());
const H2 = { "Content-Type": "application/json", Authorization: "Bearer " + amy.token };
ok("普通用户登录", login2.status === 200 && amy.user.isAdmin === false);

// 6. amy 不能访问管理接口
const forbidden = await fetch(BASE + "/api/admin/users", { headers: H2 });
ok("非管理员访问管理接口 403", forbidden.status === 403);

// 7. amy 推送进度（合法备份格式；种子属有意覆盖，带 X-Force）
const backup = { app: "word-atlas", version: 2, exported: new Date().toISOString(), progress: { version: 2, datasetId: "word-atlas-open", cards: { hut: { due: Date.now() + 86400000, s: 1, r: 1, l: 1 } }, bookmarks: [], days: { "2026-10-27": { n: 1, r: 1, c: 1, t: 30 } }, typing: [], session: null, mistakes: [] }, settings: { accent: "uk" } };
const put = await fetch(BASE + "/api/progress", { method: "PUT", headers: { ...H2, "X-Force": "1" }, body: JSON.stringify(backup) });
const putRes = await put.json();
ok("amy 推送进度", put.status === 200 && typeof putRes.updatedAt === "number");

// 7b. 盲推（不带版本号）在云端已有数据时被 409 拒绝，且响应带现有数据
const blind = await fetch(BASE + "/api/progress", { method: "PUT", headers: H2, body: JSON.stringify(backup) });
const blindRes = await blind.json();
ok("盲推被 409 拒绝", blind.status === 409 && typeof blindRes.updatedAt === "number" && !!blindRes.progress?.progress?.cards);

// 8. amy 拉取自己的进度
const get = await fetch(BASE + "/api/progress", { headers: H2 });
const getRes = await get.json();
ok("amy 拉取进度", get.status === 200 && getRes.progress?.progress?.cards?.hut && getRes.updatedAt === putRes.updatedAt);

// 9. 非法格式被拒
const badPut = await fetch(BASE + "/api/progress", { method: "PUT", headers: H2, body: JSON.stringify({ app: "other" }) });
ok("非法格式 400", badPut.status === 400);

// 10. micha 看不到 amy 的进度（用户隔离：micha 的卡片视图不含 amy 的 hut）
const mine = await fetch(BASE + "/api/progress", { headers: H });
const mineRes = await mine.json();
const amyCard = JSON.stringify(backup.progress.cards.hut);
const mineCard = mineRes.progress?.progress?.cards?.hut ? JSON.stringify(mineRes.progress.progress.cards.hut) : null;
ok("用户进度隔离", mine.status === 200 && mineCard !== amyCard);

// 11. 管理员列表能看到 amy 的统计
const list = await fetch(BASE + "/api/admin/users", { headers: H });
const listRes = await list.json();
const amyRow = listRes.users.find((u) => u.username === "amy");
ok("管理列表含 amy 统计", list.status === 200 && amyRow && amyRow.stats.cards === 1 && amyRow.stats.reviews === 1 && amyRow.stats.streak === 1 && amyRow.stats.lastActive === "2026-10-27", JSON.stringify(amyRow?.stats));

// 12. 管理员创建用户
const create = await fetch(BASE + "/api/admin/users", { method: "POST", headers: H, body: JSON.stringify({ username: "tempuser", password: "temp123456" }) });
ok("管理员创建用户", create.status === 200 && (await create.json()).user.username === "tempuser");

// 13. 重复用户名被拒
const dup = await fetch(BASE + "/api/admin/users", { method: "POST", headers: H, body: JSON.stringify({ username: "tempuser", password: "temp123456" }) });
ok("重复用户名 400", dup.status === 400);

// 14. 重置密码后旧 token 失效
const tempLogin = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "tempuser", password: "temp123456" }) });
const tempTok = (await tempLogin.json()).token;
const tempId = listRes ? (await (await fetch(BASE + "/api/admin/users", { headers: H })).json()).users.find((u) => u.username === "tempuser").id : null;
await fetch(BASE + `/api/admin/users/${tempId}/password`, { method: "POST", headers: H, body: JSON.stringify({ password: "newpass123" }) });
const stale = await fetch(BASE + "/api/me", { headers: { Authorization: "Bearer " + tempTok } });
ok("改密后旧 token 失效", stale.status === 401);
const newLogin = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "tempuser", password: "newpass123" }) });
ok("新密码可登录", newLogin.status === 200);

// 15. 删除用户
const del = await fetch(BASE + `/api/admin/users/${tempId}`, { method: "DELETE", headers: H });
ok("删除用户", del.status === 200);
const listAfter = await (await fetch(BASE + "/api/admin/users", { headers: H })).json();
ok("删除后列表不含", !listAfter.users.some((u) => u.username === "tempuser"));

// 16. 音频 Range 请求（手机 Safari 需要）
const audio = await fetch(BASE + "/atlas/audio/uk/abandon.mp3", { headers: { Range: "bytes=0-1023" } });
ok("音频 Range 206", audio.status === 206 && (await audio.arrayBuffer()).byteLength === 1024);

// 17. SPA 回退
const spa = await fetch(BASE + "/some/unknown/route");
ok("SPA 回退 200", spa.status === 200 && (await spa.text()).includes("词光"));

// 18. 路径穿越被拒
const evil = await fetch(BASE + "/..%2f..%2fserver%2fserver.mjs");
ok("路径穿越防护", evil.status !== 200 || !(await evil.text()).includes("http.createServer"));

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
