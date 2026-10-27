#!/usr/bin/env node
/*
 * 词光账号管理（手动建号，不开放注册）。
 *
 *   node server/cli.mjs add <用户名> <密码> [--admin]   创建账号
 *   node server/cli.mjs list                            列出全部账号和使用情况
 *   node server/cli.mjs passwd <用户名> <新密码>          重置密码（旧登录会全部失效）
 *   node server/cli.mjs remove <用户名>                  删除账号及其云端进度
 */
import { createUser, findUser, loadUsers, saveUsers, deleteProgress, setPassword, statsOf } from "./lib.mjs";

const [cmd, ...args] = process.argv.slice(2);
const flagAdmin = args.includes("--admin");
const positional = args.filter((a) => a !== "--admin");

function printUsers() {
  const users = loadUsers();
  if (!users.length) {
    console.log("还没有任何账号。用 add 命令创建：");
    console.log("  node server/cli.mjs add <用户名> <密码> [--admin]");
    return;
  }
  for (const u of users) {
    const stats = statsOf(u);
    const lastSync = u.lastSyncAt ? new Date(u.lastSyncAt).toLocaleString() : "从未同步";
    const lastActive = stats.lastActive || "—";
    console.log(
      `${u.isAdmin ? "[管理员] " : "         "}${u.username.padEnd(16)} 已学 ${String(stats.cards).padStart(5)} 词 · 复习 ${String(stats.reviews).padStart(6)} 次 · 连续 ${String(stats.streak).padStart(3)} 天 · 最近活跃 ${lastActive} · 最近同步 ${lastSync}`,
    );
  }
}

switch (cmd) {
  case "add": {
    const [username, password] = positional;
    if (!username || !password) {
      console.error("用法: node server/cli.mjs add <用户名> <密码> [--admin]");
      process.exit(1);
    }
    try {
      const user = createUser({ username, password, isAdmin: flagAdmin });
      console.log(`已创建${user.isAdmin ? "管理员" : "普通"}账号：${user.username}`);
    } catch (e) {
      console.error(`创建失败：${e.message}`);
      process.exit(1);
    }
    break;
  }
  case "list":
    printUsers();
    break;
  case "passwd": {
    const [username, password] = positional;
    if (!username || !password) {
      console.error("用法: node server/cli.mjs passwd <用户名> <新密码>");
      process.exit(1);
    }
    const users = loadUsers();
    const user = findUser(users, username);
    if (!user) {
      console.error("用户不存在");
      process.exit(1);
    }
    setPassword(users, user, password);
    console.log(`已重置 ${user.username} 的密码，其已登录的设备需要重新登录`);
    break;
  }
  case "remove": {
    const [username] = positional;
    if (!username) {
      console.error("用法: node server/cli.mjs remove <用户名>");
      process.exit(1);
    }
    const users = loadUsers();
    const user = findUser(users, username);
    if (!user) {
      console.error("用户不存在");
      process.exit(1);
    }
    saveUsers(users.filter((u) => u.id !== user.id));
    deleteProgress(user.id);
    console.log(`已删除 ${user.username} 及其云端进度`);
    break;
  }
  default:
    console.log("词光账号管理\n\n  add <用户名> <密码> [--admin]   创建账号\n  list                            列出账号\n  passwd <用户名> <新密码>          重置密码\n  remove <用户名>                  删除账号");
}
