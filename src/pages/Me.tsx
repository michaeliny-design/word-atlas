import { Cloud, Download, KeyRound, LogIn, LogOut, RefreshCw, RotateCcw, Trash2, Upload, UserPlus } from "lucide-react";
import { useEffect, useSyncExternalStore, useMemo, useRef, useState } from "react";
import { useAtlas } from "../atlas/context";
import {
  adminCreateUser,
  adminListUsers,
  adminRemoveUser,
  adminSetPassword,
  downloadConflict,
  dismissConflict,
  getSyncSnapshot,
  login,
  logout,
  subscribeSync,
  syncNow,
  type AdminUser,
} from "../lib/sync";
import { isMastered } from "../store/srs";
import { dayKey, exportBackup, importBackup, resetProgress, store, useStore, type Settings } from "../store/store";
import { toast } from "../ui/Toast";
import { streakOf } from "./Today";

export function Me({ privateAvailable }: { privateAvailable: boolean }) {
  const atlas = useAtlas();
  const progress = useStore((s) => s.progress);
  const settings = useStore((s) => s.settings);
  const saveError = useStore((s) => s.saveError);
  const file = useRef<HTMLInputElement>(null);

  const stats = useMemo(() => {
    const cards = Object.values(progress.cards);
    const days = Object.values(progress.days);
    const r = days.reduce((n, d) => n + d.r, 0);
    const c = days.reduce((n, d) => n + d.c, 0);
    const t = days.reduce((n, d) => n + d.t, 0);
    const now = Date.now();
    const forecast = Array.from({ length: 7 }, (_, i) => {
      const end = new Date();
      end.setHours(23, 59, 59, 999);
      end.setDate(end.getDate() + i);
      const start = new Date(end);
      start.setHours(0, 0, 0, 0);
      return cards.filter((x) => (i === 0 ? x.due <= end.getTime() : x.due >= start.getTime() && x.due <= end.getTime())).length;
    });
    void now;
    return { learned: cards.length, mastered: cards.filter(isMastered).length, reviews: r, accuracy: r ? Math.round((c / r) * 100) : 0, minutes: Math.round(t / 60), forecast };
  }, [progress]);

  const set = (patch: Partial<Settings>) => store.settings(patch);
  const download = () => {
    const blob = new Blob([exportBackup()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `word-atlas-backup-${dayKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const restore = async (f: File) => {
    if (f.size > 30 * 1024 * 1024) return toast("文件太大，不像是学习备份。", "warn");
    const r = importBackup(await f.text());
    toast(r.ok ? `已恢复 ${r.cards} 个词的记忆` : r.error, r.ok ? "ok" : "warn");
  };
  const maxF = Math.max(1, ...stats.forecast);

  return (
    <div className="page me">
      <header className="page-head">
        <p className="eyebrow">我的</p>
        <h1 className="display">你的星空</h1>
      </header>

      <section className="stat-strip">
        <div>
          <dt>连续学习</dt>
          <dd>
            {streakOf(progress.days)}
            <small>天</small>
          </dd>
        </div>
        <div>
          <dt>已点亮</dt>
          <dd>{stats.learned.toLocaleString()}</dd>
        </div>
        <div>
          <dt>长期记住</dt>
          <dd>{stats.mastered.toLocaleString()}</dd>
        </div>
        <div>
          <dt>首次正确率</dt>
          <dd>
            {stats.accuracy}
            <small>%</small>
          </dd>
        </div>
        <div>
          <dt>学习时长</dt>
          <dd>
            {stats.minutes}
            <small>分钟</small>
          </dd>
        </div>
      </section>

      <div className="me-grid">
        <section className="panel">
          <h3 className="eyebrow">过去 20 周</h3>
          <Heatmap days={progress.days} />
          <p className="muted">一格是一天，颜色越深，那天答得越多。「长期记住」指记忆稳定度超过 21 天。</p>
        </section>

        <section className="panel">
          <h3 className="eyebrow">未来 7 天的复习量</h3>
          <ol className="forecast">
            {stats.forecast.map((n, i) => (
              <li key={i}>
                <span style={{ height: `${(n / maxF) * 100}%` }} />
                <b>{n}</b>
                <small>{i === 0 ? "今天" : i === 1 ? "明天" : `+${i}`}</small>
              </li>
            ))}
          </ol>
        </section>

        <section className="panel settings">
          <h3 className="eyebrow">学习设置</h3>
          <Field label="每日新词" hint="复习不设上限，算法只安排快要遗忘的词。">
            <div className="segmented">
              {[5, 10, 15, 20, 30].map((n) => (
                <button key={n} className={settings.dailyNew === n ? "is-on" : ""} onClick={() => set({ dailyNew: n })}>
                  {n}
                </button>
              ))}
            </div>
          </Field>
          <Field label="从哪个难度开始" hint="跳过已经熟悉的低级别词。">
            <div className="segmented">
              {atlas.cefr.map((l, i) => (
                <button key={l} className={settings.startLevel === i ? "is-on" : ""} onClick={() => set({ startLevel: i })}>
                  {l}
                </button>
              ))}
            </div>
          </Field>
          <Field label="目标记忆率" hint="越高复习越频繁。90% 是大多数人的甜点。">
            <div className="segmented">
              {[0.85, 0.9, 0.95].map((n) => (
                <button key={n} className={settings.retention === n ? "is-on" : ""} onClick={() => set({ retention: n })}>
                  {Math.round(n * 100)}%
                </button>
              ))}
            </div>
          </Field>
          <Field label="发音">
            <div className="segmented">
              <button className={settings.accent === "uk" ? "is-on" : ""} onClick={() => set({ accent: "uk" })}>
                英式
              </button>
              <button className={settings.accent === "us" ? "is-on" : ""} onClick={() => set({ accent: "us" })}>
                美式
              </button>
            </div>
          </Field>
          <Field label="外观">
            <div className="segmented">
              {(
                [
                  ["system", "跟随系统"],
                  ["light", "浅色"],
                  ["dark", "深色"],
                ] as const
              ).map(([k, l]) => (
                <button key={k} className={settings.theme === k ? "is-on" : ""} onClick={() => set({ theme: k })}>
                  {l}
                </button>
              ))}
            </div>
          </Field>
          <Toggle label="自动播放发音" on={settings.autoplay} set={(v) => set({ autoplay: v })} />
          <Toggle label="界面音效" on={settings.sfx} set={(v) => set({ sfx: v })} />
          <Toggle label="开屏动画（每天一次）" on={settings.splash} set={(v) => set({ splash: v })} />
          <Toggle label="复习时加入拼写题" on={settings.spell} set={(v) => set({ spell: v })} />
          {privateAvailable && (
            <Field label="词库" hint="私人词库只在本机开发服务器中可用，不会被打包发布。">
              <div className="segmented">
                <button className={settings.dataset === "open" ? "is-on" : ""} onClick={() => set({ dataset: "open" })}>
                  开放图鉴
                </button>
                <button className={settings.dataset === "private" ? "is-on" : ""} onClick={() => set({ dataset: "private" })}>
                  私人 8000
                </button>
              </div>
            </Field>
          )}
        </section>

        <AccountPanel />
        <AdminPanel />

        <section className="panel">
          <h3 className="eyebrow">数据</h3>
          <p className="muted">进度存在本机浏览器里；登录账号后会额外自动同步到云端，换设备登录即可继续。</p>
          {saveError && <p className="warn-text">浏览器拒绝保存（可能是隐私模式或空间已满）。请尽快导出备份。</p>}
          <div className="data-actions">
            <button className="btn btn-ghost" onClick={download}>
              <Download size={18} /> 导出备份
            </button>
            <button className="btn btn-ghost" onClick={() => file.current?.click()}>
              <Upload size={18} /> 导入备份
            </button>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && restore(e.target.files[0]).finally(() => (e.target.value = ""))} />
            <button
              className="btn btn-ghost btn-danger"
              onClick={() => {
                if (confirm("确定清空这个词库的全部学习记录？此操作无法撤销，建议先导出备份。")) {
                  resetProgress();
                  toast("学习记录已清空");
                }
              }}
            >
              <RotateCcw size={18} /> 清空记录
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <div>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}

function Toggle({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <label className="field toggle">
      <b>{label}</b>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => set(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  );
}

function Heatmap({ days }: { days: Record<string, { r: number }> }) {
  const weeks = 20;
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - (weeks * 7 - 1) - end.getDay());
  const cells: { k: string; v: number; future: boolean }[] = [];
  const d = new Date(start);
  for (let i = 0; i < (weeks + 1) * 7; i++) {
    const k = dayKey(d);
    cells.push({ k, v: days[k]?.r ?? 0, future: d > end });
    d.setDate(d.getDate() + 1);
  }
  const lvl = (v: number) => (v === 0 ? 0 : v < 10 ? 1 : v < 25 ? 2 : v < 50 ? 3 : 4);
  return (
    <div className="heatmap" role="img" aria-label="学习热力图">
      {cells.map((c) => (
        <span key={c.k} className={`h${c.future ? "x" : lvl(c.v)}`} title={`${c.k} · ${c.v} 题`} />
      ))}
    </div>
  );
}

/* ---------- 账号与云同步 ---------- */

function AccountPanel() {
  const sync = useSyncExternalStore(subscribeSync, getSyncSnapshot, getSyncSnapshot);
  const [name, setName] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);

  const doLogin = async () => {
    if (!name.trim() || !pass) return toast("请输入用户名和密码", "warn");
    setBusy(true);
    try {
      await login(name.trim(), pass);
      setPass("");
      toast(`欢迎回来，${name.trim()}`, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "登录失败", "warn");
    } finally {
      setBusy(false);
    }
  };

  const lastSyncedText = sync.lastSynced ? new Date(sync.lastSynced).toLocaleString() : "尚未同步";

  return (
    <section className="panel">
      <h3 className="eyebrow">账号与云同步</h3>
      {sync.user ? (
        <>
          <p className="muted">
            当前登录 <b>{sync.user.username}</b>
            {sync.user.isAdmin && "（管理员）"}。学习进度会自动同步：换设备登录即可继续。
          </p>
          <div className="account-row">
            <button className="btn btn-ghost" onClick={() => void syncNow().then(() => toast("已同步", "ok"))} disabled={sync.syncing}>
              <RefreshCw size={18} /> {sync.syncing ? "同步中…" : "立即同步"}
            </button>
            <button className="btn btn-ghost" onClick={logout}>
              <LogOut size={18} /> 退出登录
            </button>
          </div>
          <div className="sync-meta">
            <span className={`dot ${sync.online ? "on" : "off"}`} aria-hidden="true" />
            <span className="muted">{sync.online ? "云端在线" : "云端不可达"} · 上次同步 {lastSyncedText}</span>
          </div>
          {sync.conflict && (
            <div className="conflict-box">
              <span>
                云端与本机曾同时修改进度（{new Date(sync.conflict.at).toLocaleString()}），已自动合并；云端原版本可下载
              </span>
              <span className="cell-actions">
                <button className="btn btn-ghost" onClick={downloadConflict}>
                  <Cloud size={16} /> 下载云端版本
                </button>
                <button className="btn btn-ghost" onClick={dismissConflict}>
                  知道了
                </button>
              </span>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted">不登录也能完整使用，进度存在本机。登录后自动云端同步、跨设备接续。</p>
          <div className="login-form">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="用户名" autoComplete="username" enterKeyHint="next" />
            <input
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              placeholder="密码"
              autoComplete="current-password"
              onKeyDown={(e) => e.key === "Enter" && void doLogin()}
            />
            <button className="btn btn-ghost" onClick={() => void doLogin()} disabled={busy}>
              <LogIn size={18} /> {busy ? "登录中…" : "登录"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/* ---------- 管理员：用户管理 ---------- */

function AdminPanel() {
  const sync = useSyncExternalStore(subscribeSync, getSyncSnapshot, getSyncSnapshot);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [name, setName] = useState("");
  const [pass, setPass] = useState("");
  const [asAdmin, setAsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  const isAdmin = !!sync.user?.isAdmin;
  useEffect(() => {
    if (!isAdmin) return;
    adminListUsers()
      .then(setUsers)
      .catch((e: unknown) => toast(e instanceof Error ? e.message : "加载用户失败", "warn"));
  }, [isAdmin, reload]);

  if (!isAdmin) return null;
  if (!users) {
    return (
      <section className="panel">
        <h3 className="eyebrow">用户管理</h3>
        <p className="muted">加载中…</p>
      </section>
    );
  }

  const add = async () => {
    if (!name.trim() || !pass) return toast("请输入用户名和密码", "warn");
    setBusy(true);
    try {
      await adminCreateUser(name.trim(), pass, asAdmin);
      toast(`已创建${asAdmin ? "管理员" : "用户"}：${name.trim()}`, "ok");
      setName("");
      setPass("");
      setAsAdmin(false);
      setReload((r) => r + 1);
    } catch (e) {
      toast(e instanceof Error ? e.message : "创建失败", "warn");
    } finally {
      setBusy(false);
    }
  };

  const resetPw = (u: AdminUser) => {
    const next = prompt(`为 ${u.username} 设置新密码（至少 6 位）：`);
    if (!next) return;
    adminSetPassword(u.id, next)
      .then(() => toast(`已重置 ${u.username} 的密码`, "ok"))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : "重置失败", "warn"));
  };

  const remove = (u: AdminUser) => {
    if (!confirm(`删除 ${u.username} 及其云端进度？此操作无法撤销。`)) return;
    adminRemoveUser(u.id)
      .then(() => {
        toast(`已删除 ${u.username}`);
        setReload((r) => r + 1);
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : "删除失败", "warn"));
  };

  return (
    <section className="panel">
      <h3 className="eyebrow">
        用户管理 <button className="btn btn-ghost" onClick={() => setReload((r) => r + 1)} style={{ marginLeft: 8 }}><RefreshCw size={14} /> 刷新</button>
      </h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>用户</th>
              <th>已学词</th>
              <th>复习次数</th>
              <th>连续天数</th>
              <th>最近活跃</th>
              <th>最近同步</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.username}
                  {u.isAdmin && <small> · 管理员</small>}
                </td>
                <td>{u.stats.cards.toLocaleString()}</td>
                <td>{u.stats.reviews.toLocaleString()}</td>
                <td>{u.stats.streak}</td>
                <td>{u.stats.lastActive ?? "—"}</td>
                <td>{u.lastSyncAt ? new Date(u.lastSyncAt).toLocaleString() : "从未"}</td>
                <td className="cell-actions">
                  <button className="link-btn" onClick={() => resetPw(u)} title="重置密码">
                    <KeyRound size={15} />
                  </button>
                  {u.id !== sync.user?.id && (
                    <button className="link-btn" onClick={() => remove(u)} title="删除用户">
                      <Trash2 size={15} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="admin-add">
        <UserPlus size={18} aria-hidden="true" />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="新用户名" />
        <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="密码（≥6位）" />
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={asAdmin} onChange={(e) => setAsAdmin(e.target.checked)} /> 设为管理员
        </label>
        <button className="btn btn-ghost" onClick={() => void add()} disabled={busy}>
          创建
        </button>
      </div>
    </section>
  );
}
