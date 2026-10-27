/**
 * 重新播种 amy 的云端进度：使用完整 CardState 字段（与 src/store/srs.ts 的
 * review() 输出一致），确保前端 sanitizeProgress 不会丢弃卡片。
 * 用法: $env:SEED_PASS="..."; node server/seed-amy.mjs
 * 密码从环境变量注入，避免真实凭据进入仓库。
 */
const BASE = process.env.SEED_BASE || "http://localhost:5188";
const USERNAME = process.env.SEED_USER || "amy";
const PASSWORD = process.env.SEED_PASS || "";
if (!PASSWORD) {
  console.error("需要环境变量 SEED_PASS");
  process.exit(1);
}

const DAY = 86400000;
const now = Date.now();

// hut：3 天前初见，复习 3 次全 Good，已进入 Review 态（st=2），未达长期记住（s < 21）
const hut = {
  due: now + 2 * DAY,
  s: 5.2,
  d: 6.3,
  el: 1,
  sd: 3,
  ls: 0,
  reps: 3,
  lapses: 0,
  st: 2,
  last: now - DAY,
  seen: now - 3 * DAY,
};

const today = new Date();
const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const backup = {
  app: "word-atlas",
  version: 2,
  exported: new Date(now).toISOString(),
  progress: {
    version: 2,
    datasetId: "word-atlas-open",
    cards: { hut },
    bookmarks: [],
    days: {
      [dayKey(today)]: { n: 0, r: 1, c: 1, t: 90 },
      [dayKey(new Date(now - DAY))]: { n: 1, r: 2, c: 2, t: 240 },
    },
    typing: [],
    session: null,
    mistakes: [],
  },
  settings: {
    accent: "uk",
    autoplay: true,
    dailyNew: 10,
    retention: 0.9,
    theme: "dark",
    sfx: true,
    spell: true,
    onboarded: true,
    dataset: "open",
    ambience: "stars",
    ambienceVolume: 0.45,
  },
};

// 1. 登录
const login = await fetch(`${BASE}/api/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
});
if (login.status !== 200) throw new Error(`登录失败: HTTP ${login.status}`);
const { token } = await login.json();
const H = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

// 2. 推送完整备份（种子属有意覆盖，带 X-Force）
const put = await fetch(`${BASE}/api/progress`, { method: "PUT", headers: { ...H, "X-Force": "1" }, body: JSON.stringify(backup) });
const putRes = await put.json();
if (put.status !== 200) throw new Error(`推送失败: HTTP ${put.status} ${JSON.stringify(putRes)}`);
console.log(`已推送，服务端时间戳 updatedAt=${putRes.updatedAt}`);

// 3. 回读校验：所有 CardState 字段必须完整保留
const get = await fetch(`${BASE}/api/progress`, { headers: H });
const getRes = await get.json();
const card = getRes.progress?.progress?.cards?.hut;
const need = ["due", "s", "d", "el", "sd", "ls", "reps", "lapses", "st", "seen"];
const missing = need.filter((k) => typeof card?.[k] !== "number");
if (get.status !== 200 || !card) throw new Error("回读失败：云端没有 hut 卡片");
if (missing.length) throw new Error(`回读卡片缺字段: ${missing.join(",")}`);
console.log("回读校验通过：11 个 CardState 字段完整");

// 4. 管理员统计口径
const adminLogin = await fetch(`${BASE}/api/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: process.env.ADMIN_USER || "micha", password: process.env.ADMIN_PASS || PASSWORD }),
});
const adminTok = (await adminLogin.json()).token;
const list = await (await fetch(`${BASE}/api/admin/users`, { headers: { Authorization: `Bearer ${adminTok}` } })).json();
const row = list.users.find((u) => u.username === USERNAME);
console.log(`管理员统计: cards=${row.stats.cards} reviews=${row.stats.reviews} streak=${row.stats.streak} lastActive=${row.stats.lastActive}`);
if (row.stats.cards !== 1) throw new Error("管理员统计的卡片数不对");
console.log("\n播种完成。浏览器端清空 localStorage 后登录 amy，应看到「已点亮」= 1。");
