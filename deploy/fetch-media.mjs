#!/usr/bin/env node
// 按 PUBLIC_MANIFEST.json 从 jsDelivr CDN 拉取图鉴媒体（零依赖）。
// 幂等：已存在且大小一致的文件自动跳过；--verify 可对全部文件做 sha256 校验。
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONCURRENCY = Number(process.env.MEDIA_CONCURRENCY || 48);
const VERIFY = process.argv.includes("--verify");
const BASE = process.env.MEDIA_BASE || "https://cdn.jsdelivr.net/gh/designfuchen/word-atlas@main/";

const raw = fs.readFileSync(path.join(root, "PUBLIC_MANIFEST.json"), "utf8");
const { items } = JSON.parse(raw.replace(/^\uFEFF/, ""));
const todo = items.filter((i) => i.path.startsWith("public/atlas/"));
const agent = new https.Agent({ keepAlive: true, maxSockets: CONCURRENCY, scheduling: "lifo" });

const t0 = Date.now();
let downloaded = 0;
let bytes = 0;
const failures = [];

const download = (item) =>
  new Promise((resolve) => {
    const dest = path.join(root, item.path);
    const fail = (n, err) => {
      if (n < 5) setTimeout(() => attempt(n + 1), 1000 * (n + 1));
      else {
        failures.push(`${item.path}: ${err.message}`);
        resolve();
      }
    };
    const attempt = (n) => {
      const req = https.get(BASE + item.path, { agent }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return fail(n, new Error(`HTTP ${res.statusCode}`));
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = dest + ".part";
        const out = fs.createWriteStream(tmp);
        res.pipe(out);
        res.on("error", (e) => {
          out.destroy();
          try {
            fs.unlinkSync(tmp);
          } catch {}
          fail(n, e);
        });
        out.on("finish", () => {
          fs.renameSync(tmp, dest);
          downloaded++;
          bytes += item.bytes;
          resolve();
        });
        out.on("error", (e) => {
          try {
            fs.unlinkSync(tmp);
          } catch {}
          fail(n, e);
        });
      });
      req.on("error", (e) => fail(n, e));
      req.setTimeout(60_000, function () {
        this.destroy(new Error("timeout"));
      });
    };
    attempt(0);
  });

const queue = todo.filter((item) => {
  try {
    if (fs.statSync(path.join(root, item.path)).size === item.bytes) return false;
  } catch {}
  return true;
});
const skipped = todo.length - queue.length;
console.log(`媒体清单 ${todo.length} 个文件：已就绪 ${skipped}，需下载 ${queue.length}（并发 ${CONCURRENCY}）`);

let cursor = 0;
const worker = async () => {
  while (cursor < queue.length) {
    await download(queue[cursor++]);
    if ((downloaded + failures.length) % 500 === 0)
      console.log(`进度 ${downloaded + failures.length} / ${queue.length}（${(bytes / 1048576).toFixed(1)} MB）`);
  }
};
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));

if (VERIFY) {
  console.log("sha256 校验全部文件 …");
  for (const item of todo) {
    try {
      const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, item.path))).digest("hex");
      if (hash !== item.sha256) failures.push(`${item.path}: sha256 不匹配`);
    } catch (e) {
      failures.push(`${item.path}: ${e.message}`);
    }
  }
}

console.log(
  `完成：下载 ${downloaded}（${(bytes / 1048576).toFixed(1)} MB），跳过 ${skipped}，失败 ${failures.length}，耗时 ${Math.round((Date.now() - t0) / 1000)}s`,
);
if (failures.length) {
  console.log(failures.slice(0, 10).join("\n"));
  process.exit(1);
}
