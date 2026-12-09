import { Cloud, Copy, Download, FileSpreadsheet, KeyRound, LogIn, LogOut, RefreshCw, RotateCcw, Trash2, Upload, UserPlus } from "lucide-react";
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
import { exportAnkiCsv } from "../store/anki";
import { applySpellSetting } from "../store/session";
import { isMastered } from "../store/srs";
import { dayKey, exportBackup, importBackup, resetProgress, store, useStore, type Settings } from "../store/store";
import { toast } from "../ui/Toast";
import { Sheet } from "../ui/Sheet";
import { streakOf } from "./Today";

export function Me({ privateAvailable }: { privateAvailable: boolean }) {
  const atlas = useAtlas();
  const progress = useStore((s) => s.progress);
  const settings = useStore((s) => s.settings);
  const saveError = useStore((s) => s.saveError);
  const file = useRef<HTMLInputElement>(null);
  const [customDaily, setCustomDaily] = useState(() => String(settings.dailyNew));
  useEffect(() => {
    setCustomDaily(String(settings.dailyNew));
  }, [settings.dailyNew]);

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
  const downloadAnki = () => {
    const { csv, count } = exportAnkiCsv(atlas, progress);
    if (!count) return toast("还没有已学或收藏的词，先去学几个吧。", "warn");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `word-atlas-anki-${dayKey()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`已导出 ${count} 个词（Anki CSV）`, "ok");
  };
  const restore = async (f: File) => {
    if (f.size > 30 * 1024 * 1024) return toast("文件太大，不像是学习备份。", "warn");
    const existing = Object.keys(store.get().progress.cards).length;
    if (existing && !confirm(`导入备份会覆盖当前 ${existing} 个词的学习记录，确定继续？`)) return;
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

      <dl className="stat-strip">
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
      </dl>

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
            <div className="daily-new-control">
              <div className="segmented">
                {[5, 10, 15, 20, 30, 50].map((n) => (
                  <button key={n} className={settings.dailyNew === n ? "is-on" : ""} onClick={() => set({ dailyNew: n })}>
                    {n}
                  </button>
                ))}
              </div>
              <label className="daily-new-custom">
                <span>自定义</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  inputMode="numeric"
                  aria-label="自定义每日新词数"
                  value={customDaily}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setCustomDaily(raw);
                    const n = parseInt(raw, 10);
                    if (Number.isFinite(n) && n >= 1 && n <= 100) set({ dailyNew: n });
                  }}
                  onBlur={() => {
                    const n = parseInt(customDaily, 10);
                    if (!Number.isFinite(n)) {
                      setCustomDaily(String(settings.dailyNew));
                    } else {
                      const clamped = Math.max(1, Math.min(100, Math.round(n)));
                      set({ dailyNew: clamped });
                      setCustomDaily(String(clamped));
                    }
                  }}
                />
              </label>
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
          <Toggle
            label="复习时加入拼写题"
            on={settings.spell}
            set={(v) => {
              set({ spell: v });
              if (!v) {
                const nextSettings = { ...store.get().settings, spell: false };
                store.progress((p) => applySpellSetting(atlas, p, nextSettings));
              }
            }}
          />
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
            <button className="btn btn-ghost" onClick={downloadAnki}>
              <FileSpreadsheet size={18} /> 导出 Anki CSV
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
            <button className="btn btn-ghost" onClick={() => void logout()}>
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

/** 去掉易混淆字符的随机密码（小写字母 + 数字，8 位）。 */
const PW_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function randomPassword(n = 8) {
  const buf = new Uint32Array(n);
  crypto.getRandomValues(buf);
  return Array.from(buf, (x) => PW_ALPHABET[x % PW_ALPHABET.length]).join("");
}

async function copyAccount(username: string, password: string) {
  const text = `词光账号\n用户名：${username}\n密码：${password}`;
  // navigator.clipboard 仅 HTTPS/localhost 可用，HTTP 站点降级 execCommand
  let ok = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {}
  }
  if (!ok) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ok = document.execCommand("copy");
    ta.remove();
  }
  toast(ok ? "账号密码已复制，可直接粘贴发给对方" : "复制失败，请手动抄录上面的账号密码", ok ? "ok" : "warn");
}

/** 创建/改密成功后展示一次的账号凭证。 */
function CredentialCard({ username, password }: { username: string; password: string }) {
  return (
    <div className="credential-box">
      <dl>
        <div>
          <dt>用户名</dt>
          <dd>{username}</dd>
        </div>
        <div>
          <dt>密码</dt>
          <dd className="pw">{password}</dd>
        </div>
      </dl>
      <p className="muted">密码只显示这一次，请复制保存并告知对方。</p>
      <button className="btn btn-ghost" onClick={() => void copyAccount(username, password)}>
        <Copy size={16} /> 复制账号密码
      </button>
    </div>
  );
}

function AdminPanel() {
  const sync = useSyncExternalStore(subscribeSync, getSyncSnapshot, getSyncSnapshot);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  // 添加用户
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPass, setNewPass] = useState(() => randomPassword());
  const [asAdmin, setAsAdmin] = useState(false);
  const [addDone, setAddDone] = useState<{ username: string; password: string } | null>(null);

  // 重置密码
  const [pwTarget, setPwTarget] = useState<AdminUser | null>(null);
  const [pwValue, setPwValue] = useState("");
  const [pwDone, setPwDone] = useState<{ username: string; password: string } | null>(null);

  // 删除用户
  const [delTarget, setDelTarget] = useState<AdminUser | null>(null);

  const isAdmin = !!sync.user?.isAdmin;
  useEffect(() => {
    if (!isAdmin) return;
    adminListUsers()
      .then(setUsers)
      .catch((e: unknown) => toast(e instanceof Error ? e.message : "加载用户失败", "warn"));
  }, [isAdmin, reload]);

  if (!isAdmin) return null;

  const reloadList = () => setReload((r) => r + 1);

  const add = async () => {
    const name = newName.trim().toLowerCase();
    if (!name) return toast("请输入用户名", "warn");
    if (newPass.length < 6) return toast("密码至少 6 位", "warn");
    setBusy(true);
    try {
      await adminCreateUser(name, newPass, asAdmin);
      setAddDone({ username: name, password: newPass });
      setNewName("");
      setNewPass(randomPassword());
      setAsAdmin(false);
      reloadList();
    } catch (e) {
      toast(e instanceof Error ? e.message : "创建失败", "warn");
    } finally {
      setBusy(false);
    }
  };

  const resetPw = async () => {
    if (!pwTarget) return;
    if (pwValue.length < 6) return toast("密码至少 6 位", "warn");
    setBusy(true);
    try {
      await adminSetPassword(pwTarget.id, pwValue);
      setPwDone({ username: pwTarget.username, password: pwValue });
      setPwValue("");
      reloadList();
    } catch (e) {
      toast(e instanceof Error ? e.message : "重置失败", "warn");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!delTarget) return;
    setBusy(true);
    try {
      await adminRemoveUser(delTarget.id);
      toast(`已删除 ${delTarget.username}`);
      setDelTarget(null);
      reloadList();
    } catch (e) {
      toast(e instanceof Error ? e.message : "删除失败", "warn");
    } finally {
      setBusy(false);
    }
  };

  if (!users) {
    return (
      <section className="panel">
        <h3 className="eyebrow">用户管理</h3>
        <p className="muted">加载中…</p>
      </section>
    );
  }

  return (
    <section className="panel">
      <h3 className="eyebrow admin-title">
        用户管理
        <span className="admin-toolbar">
          <button className="btn btn-ghost" onClick={reloadList}>
            <RefreshCw size={15} /> 刷新
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              setAddDone(null);
              setAdding(true);
            }}
          >
            <UserPlus size={15} /> 添加用户
          </button>
        </span>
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
                  <button
                    className="link-btn"
                    onClick={() => {
                      setPwValue("");
                      setPwDone(null);
                      setPwTarget(u);
                    }}
                  >
                    <KeyRound size={14} /> 改密
                  </button>
                  {u.id !== sync.user?.id && (
                    <button className="link-btn link-danger" onClick={() => setDelTarget(u)}>
                      <Trash2 size={14} /> 删除
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 添加用户 */}
      <Sheet open={adding} onClose={() => setAdding(false)} label="添加用户">
        {addDone ? (
          <div className="sheet-body">
            <h3 className="sheet-title">用户已创建</h3>
            <CredentialCard username={addDone.username} password={addDone.password} />
            <div className="admin-form-actions">
              <button
                className="btn btn-primary"
                onClick={() => {
                  setAdding(false);
                  setAddDone(null);
                }}
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <div className="sheet-body">
            <h3 className="sheet-title">添加用户</h3>
            <div className="admin-form">
              <label>
                用户名
                <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="3-24 位，小写字母 / 数字 / _ / -" autoComplete="off" enterKeyHint="next" />
              </label>
              <label>
                初始密码
                <span className="pw-row">
                  <input value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="至少 6 位" autoComplete="new-password" />
                  <button className="btn btn-ghost" onClick={() => setNewPass(randomPassword())} title="随机生成">
                    随机
                  </button>
                </span>
              </label>
              <Toggle label="设为管理员（可管理其他用户）" on={asAdmin} set={setAsAdmin} />
            </div>
            <div className="admin-form-actions">
              <button className="btn btn-ghost" onClick={() => setAdding(false)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void add()} disabled={busy}>
                {busy ? "创建中…" : "创建用户"}
              </button>
            </div>
          </div>
        )}
      </Sheet>

      {/* 重置密码 */}
      <Sheet open={!!pwTarget} onClose={() => setPwTarget(null)} label="重置密码">
        {pwDone ? (
          <div className="sheet-body">
            <h3 className="sheet-title">密码已重置</h3>
            <CredentialCard username={pwDone.username} password={pwDone.password} />
            <div className="admin-form-actions">
              <button
                className="btn btn-primary"
                onClick={() => {
                  setPwTarget(null);
                  setPwDone(null);
                }}
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          pwTarget && (
            <div className="sheet-body">
              <h3 className="sheet-title">重置 {pwTarget.username} 的密码</h3>
              <div className="admin-form">
                <label>
                  新密码
                  <span className="pw-row">
                    <input value={pwValue} onChange={(e) => setPwValue(e.target.value)} placeholder="至少 6 位" autoComplete="new-password" />
                    <button className="btn btn-ghost" onClick={() => setPwValue(randomPassword())} title="随机生成">
                      随机
                    </button>
                  </span>
                </label>
              </div>
              <p className="muted">重置后该用户所有已登录设备会被强制下线，需要用新密码重新登录。</p>
              <div className="admin-form-actions">
                <button className="btn btn-ghost" onClick={() => setPwTarget(null)}>
                  取消
                </button>
                <button className="btn btn-primary" onClick={() => void resetPw()} disabled={busy}>
                  {busy ? "重置中…" : "确认重置"}
                </button>
              </div>
            </div>
          )
        )}
      </Sheet>

      {/* 删除用户 */}
      <Sheet open={!!delTarget} onClose={() => setDelTarget(null)} label="删除用户">
        {delTarget && (
          <div className="sheet-body">
            <h3 className="sheet-title">删除用户 {delTarget.username}？</h3>
            <p className="admin-danger-text">该账号的云端学习进度会被一并删除，此操作无法撤销。</p>
            <p className="muted">
              已学 {delTarget.stats.cards.toLocaleString()} 词 · 复习 {delTarget.stats.reviews.toLocaleString()} 次
              {delTarget.stats.lastActive ? ` · 最近活跃 ${delTarget.stats.lastActive}` : ""}
            </p>
            <div className="admin-form-actions">
              <button className="btn btn-ghost" onClick={() => setDelTarget(null)}>
                取消
              </button>
              <button className="btn btn-danger" onClick={() => void remove()} disabled={busy}>
                <Trash2 size={16} /> {busy ? "删除中…" : "确认删除"}
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </section>
  );
}
