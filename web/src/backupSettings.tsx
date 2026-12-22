import { useState, useEffect, useCallback } from "react";
import {
  CloudUpload,
  LockKeyhole,
  ShieldCheck,
  Plus,
  HardDrive,
} from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "./components/ui/card";
import {
  defaults,
  bytes,
  clockCron,
  scheduleName,
  type TargetConfig,
  type Schedule,
} from "./backupDomain";

type Target = {
  id: string;
  config: TargetConfig;
  next_run?: string;
  retry_at?: string;
  error: string;
  busy: boolean;
  pending: boolean;
  count: number;
  last?: { at: string; uploaded: number };
};
type Status = {
  targets: Target[];
  repository: string;
  fingerprint: string;
  limit: number;
};
type Version = {
  id: string;
  reason: string;
  started: string;
  finished: string;
  logical: number;
  uploaded: number;
  reused: number;
  verified?: string;
  decrypted?: string;
  verify_error: boolean;
};
type Request = <T = void>(
  route: string,
  body?: unknown,
  method?: string,
) => Promise<T>;
const field =
  "w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm";
const hint = "text-xs text-muted-foreground leading-relaxed";
const date = (value?: string) =>
  value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "—";
function message(e: unknown) {
  return e instanceof Error ? e.message : "请求失败";
}
async function call<T>(
  token: string,
  route: string,
  body?: unknown,
  method?: string,
): Promise<T> {
  const response = await fetch("/api/v1/backups/" + route, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    cache: "no-store",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw Object.assign(
      new Error((await response.json().catch(() => ({}))).error || "请求失败"),
      { status: response.status },
    );
  if (response.status === 204) return undefined as T;
  return route === "key" ? ((await response.blob()) as T) : response.json();
}
function EditTarget({
  item,
  request,
  close,
  update,
}: {
  item?: Target;
  request: Request;
  close: () => void;
  update: () => void;
}) {
  const [c, set] = useState(item?.config ?? defaults),
    [secret, setSecret] = useState(""),
    [busy, setBusy] = useState(false),
    [info, notify] = useState("");
  const [preview, setPreview] = useState(""),
    [valid, setValid] = useState(true);
  const s = c.schedule;
  const change = (v: Partial<TargetConfig>) => {
    set({ ...c, ...v });
    notify("");
  };
  const schedule = (v: Partial<Schedule>) =>
    change({ schedule: { ...s, ...v } });
  const [m, h, , , day] = s.cron.split(" ");
  const clock = h?.padStart(2, "0") + ":" + m?.padStart(2, "0");
  useEffect(() => {
    let current = true;
    const id = setTimeout(
      () =>
        request<string[]>("preview", s)
          .then((t) => {
            if (current) {
              setPreview(t.map(date).join(" · "));
              setValid(true);
            }
          })
          .catch((e) => {
            if (current) {
              setValid(false);
              setPreview(message(e));
            }
          }),
      250,
    );
    return () => {
      current = false;
      clearTimeout(id);
    };
  }, [s, request]);
  async function perform(what: "targets" | "test" | "delete") {
    if (
      what === "delete" &&
      !confirm("删除本地配置及本地任务记录？远端历史版本将永久保留。")
    )
      return;
    setBusy(true);
    notify("");
    try {
      if (what === "delete")
        await request("targets/" + item?.id, undefined, "DELETE");
      else await request(what, { ...c, id: item?.id, secret });
      if (what === "test") notify("写入、读取和目录访问测试通过");
      else {
        close();
        update();
      }
    } catch (e) {
      notify(message(e));
    } finally {
      setBusy(false);
    }
  }
  function input(
    key: "name" | "endpoint" | "prefix" | "username" | "bucket" | "region",
    label: string,
    placeholder = "",
  ) {
    return (
      <label>
        {label}
        <Input
          value={c[key]}
          disabled={!!item && key !== "name"}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(e) => change({ [key]: e.target.value })}
        />
      </label>
    );
  }
  const s3 = c.type === "s3";
  return (
    <fieldset
      disabled={busy}
      className="min-w-0 space-y-4 rounded-xl border bg-muted/20 p-4 text-sm"
    >
      <div className="font-semibold">
        {item ? "编辑备份目标" : "添加备份目标"}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {input("name", "名称", "家庭 NAS")}
        <label>
          存储类型
          <select
            className={field}
            disabled={!!item}
            value={c.type}
            onChange={(e) => {
              change({
                type: e.target.value as TargetConfig["type"],
                username: "",
                endpoint: "",
                allow_http: false,
              });
              setSecret("");
            }}
          >
            <option value="webdav">WebDAV</option>
            <option value="s3">S3 兼容存储</option>
          </select>
        </label>
        {input("endpoint", s3 ? "Endpoint" : "服务器地址", "https://")}
        {input("prefix", "目录前缀（可选）", "eir")}
        {input("username", s3 ? "Access Key ID" : "用户名")}
        <label>
          {s3 ? "Secret Access Key" : "密码或应用专用密码"}
          <Input
            type="password"
            autoComplete="new-password"
            placeholder={item ? "留空保留原凭据" : ""}
            value={secret}
            onChange={(e) => {
              setSecret(e.target.value);
              notify("");
            }}
          />
        </label>
        {s3 && (
          <>
            {input("bucket", "Bucket")}
            {input("region", "Region")}
            <label>
              <input
                type="checkbox"
                disabled={!!item}
                checked={c.path_style}
                onChange={(e) => change({ path_style: e.target.checked })}
              />{" "}
              使用路径式寻址（Path-style）
            </label>
          </>
        )}
      </div>
      {item && (
        <p className={hint}>
          如需更换地址、目录或账号，请新建目标，确保旧版本可用。
        </p>
      )}
      <label className="block">
        <input
          type="checkbox"
          disabled={!!item}
          checked={c.allow_http}
          onChange={(e) => change({ allow_http: e.target.checked })}
        />{" "}
        允许此内网目标使用 HTTP
      </label>
      {c.allow_http && (
        <p className="text-amber-700">
          HTTP 可能暴露登录凭据，仅在可信私有网络使用。
        </p>
      )}
      <div className="flex flex-wrap gap-4 border-t pt-3">
        <label>
          <input
            type="checkbox"
            checked={c.enabled}
            onChange={(e) => change({ enabled: e.target.checked })}
          />{" "}
          启用目标
        </label>
        <label>
          <input
            type="checkbox"
            checked={c.realtime}
            onChange={(e) => change({ realtime: e.target.checked })}
          />{" "}
          实时备份（合并 30 秒）
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          定时备份
          <select
            className={field}
            value={s.mode}
            onChange={(e) => {
              const mode = e.target.value as Schedule["mode"];
              schedule({
                mode,
                cron:
                  mode === "weekly"
                    ? "0 3 * * 0"
                    : mode === "daily"
                      ? "0 3 * * *"
                      : s.cron,
              });
            }}
          >
            <option value="off">关闭</option>
            <option value="interval">每隔 N 小时</option>
            <option value="daily">每天</option>
            <option value="weekly">每周</option>
            <option value="cron">高级 Cron</option>
          </select>
        </label>
        {s.mode === "interval" && (
          <label>
            间隔小时数
            <Input
              type="number"
              min={1}
              max={8760}
              value={s.hours}
              onChange={(e) => schedule({ hours: Number(e.target.value) })}
            />
          </label>
        )}
        {s.mode === "weekly" && (
          <label>
            星期
            <select
              className={field}
              value={day}
              onChange={(e) =>
                schedule({ cron: clockCron(clock, e.target.value) })
              }
            >
              {Array.from("日一二三四五六").map((d, i) => (
                <option key={d} value={i}>
                  星期{d}
                </option>
              ))}
            </select>
          </label>
        )}
        {(s.mode === "daily" || s.mode === "weekly") && (
          <label>
            执行时间
            <Input
              type="time"
              value={clock}
              onChange={(e) => {
                if (e.target.value)
                  schedule({ cron: clockCron(e.target.value, day) });
              }}
            />
          </label>
        )}
        {s.mode === "cron" && (
          <label>
            Cron（分 时 日 月 周）
            <Input
              value={s.cron}
              onChange={(e) => schedule({ cron: e.target.value })}
            />
          </label>
        )}
        {s.mode !== "off" && (
          <label>
            时区
            <Input
              value={s.zone}
              onChange={(e) => schedule({ zone: e.target.value })}
            />
          </label>
        )}
      </div>
      {preview && (
        <p className={valid ? hint : "text-destructive"}>
          {valid ? "后续三次（本机时间） " : ""}
          {preview}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => perform("test")}>
          测试连接
        </Button>
        <Button
          size="sm"
          disabled={!valid || !c.name.trim() || !c.endpoint}
          onClick={() => perform("targets")}
        >
          保存目标
        </Button>
        <Button size="sm" variant="ghost" onClick={close}>
          取消
        </Button>
        {item && (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            onClick={() => perform("delete")}
          >
            删除目标
          </Button>
        )}
      </div>
      <p role="status">{busy ? "正在处理…" : info}</p>
    </fieldset>
  );
}

function History({ target, request }: { target: Target; request: Request }) {
  const [rows, setRows] = useState<Version[]>([]),
    [offset, setOffset] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const base = "targets/" + target.id + "/";
  const refresh = useCallback(
    () =>
      request<Version[]>(base + "history?offset=" + offset)
        .then(setRows)
        .catch((e) => setError(message(e))),
    [request, base, offset],
  );
  useEffect(() => {
    void refresh();
  }, [refresh, target.count]);
  async function verify(snapshot: string, receipt = false) {
    const proof = receipt
      ? prompt("输入 eir-backup verify 或 restore 输出的解密回执")?.trim()
      : "";
    if (receipt && !proof) return;
    setBusy(true);
    setError("");
    try {
      await request(base + "verify", { snapshot, proof });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      await refresh();
    }
  }
  return (
    <div className="mt-3 space-y-2 border-t pt-3 text-xs">
      {busy && <p>正在校验，请保持页面打开…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {!rows.length && <p>暂无已完成版本</p>}
      {rows.map((v) => (
        <div className="space-y-1.5 rounded-lg bg-muted/50 p-3" key={v.id}>
          <strong>
            {date(v.started)} ·{" "}
            {v.reason === "manual"
              ? "手动 / 首次"
              : v.reason === "scheduled"
                ? "定时"
                : "实时"}
          </strong>
          <code className="block break-all select-all">{v.id}</code>
          <p>
            总计 {bytes(v.logical)} · 上传 {bytes(v.uploaded)} · 去重{" "}
            {Math.round((100 * v.reused) / Math.max(1, v.logical))}% · 耗时{" "}
            {Math.ceil((Date.parse(v.finished) - Date.parse(v.started)) / 1000)}{" "}
            秒
          </p>
          <p
            className={v.verify_error ? "text-destructive" : "text-emerald-700"}
          >
            {v.verify_error
              ? "密文校验失败"
              : v.verified
                ? "密文校验通过 · " + date(v.verified)
                : "上传成功"}
          </p>
          {v.decrypted && <p>解密回执已确认 · {date(v.decrypted)}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => verify(v.id)}
            >
              校验密文
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => verify(v.id, true)}
            >
              登记解密回执
            </Button>
          </div>
        </div>
      ))}
      {offset > 0 && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setOffset(offset - 30)}
        >
          上一页
        </Button>
      )}
      {offset + 30 < target.count && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setOffset(offset + 30)}
        >
          下一页
        </Button>
      )}
    </div>
  );
}

export function BackupSettings() {
  const [token, setToken] = useState(""),
    [password, setPassword] = useState(""),
    [status, setStatus] = useState<Status>(),
    [notice, notify] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(""),
    [history, showHistory] = useState(""),
    [downloaded, setDownloaded] = useState(false);
  const reset = useCallback(() => {
    setToken("");
    setStatus(undefined);
    setEdit("");
    showHistory("");
    setDownloaded(false);
    notify("");
  }, []);
  const request: Request = useCallback(
    async <T,>(path: string, body?: unknown, method?: string) => {
      try {
        return await call<T>(token, path, body, method);
      } catch (e) {
        if ((e as { status: number }).status === 401) reset();
        throw e;
      }
    },
    [token, reset],
  );
  const refresh = useCallback(async () => {
    try {
      setStatus(await request<Status>("status"));
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, [request]);
  useEffect(() => {
    if (!token) return;
    void refresh();
    const poll = setInterval(refresh, 5000);
    const expiry = setTimeout(reset, 900000);
    return () => {
      clearInterval(poll);
      clearTimeout(expiry);
    };
  }, [token, refresh, reset]);
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    notify("");
    setError("");
    try {
      await fn();
    } catch (e) {
      notify(message(e));
    } finally {
      setBusy(false);
    }
  }
  function run(id?: string) {
    void action(async () => {
      await request("run", { id });
      notify("备份已排队");
      await refresh();
    });
  }
  async function download() {
    if (!window.isSecureContext)
      throw new Error("请使用 HTTPS 或 localhost 下载恢复文件");
    const blob = await request<Blob>("key", {});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "eir-recovery.key";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    setDownloaded(true);
  }
  async function activate(file: File) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await file.arrayBuffer(),
    );
    await request("activate", {
      digest: Array.from(new Uint8Array(digest), (v) =>
        v.toString(16).padStart(2, "0"),
      ).join(""),
    });
    await refresh();
    notify("恢复文件已确认，请离线妥善保管。");
  }
  const targets = status?.targets ?? [];
  const enabled = targets.filter((t) => t.config.enabled);
  return (
    <Card className="health-card min-w-0 gap-4" id="backups">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CloudUpload className="size-5 text-primary" />
            数据备份
          </span>
          {token && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void request("lock", {}).catch(() => {});
                reset();
              }}
            >
              <LockKeyhole />
              锁定
            </Button>
          )}
        </CardTitle>
        <CardDescription>
          将完整实例加密备份到 WebDAV 和 S3，可在多个位置永久保留。
        </CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 space-y-4 text-sm">
        {!token ? (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                if (!window.isSecureContext)
                  throw new Error("请使用 HTTPS 或 localhost 解锁备份管理");
                const result = await request<{ token: string }>("unlock", {
                  password,
                });
                setPassword("");
                setToken(result.token);
              });
            }}
          >
            <Input
              className="min-w-32 flex-1"
              aria-label="备份管理口令"
              type="password"
              autoComplete="current-password"
              value={password}
              placeholder="备份管理口令"
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button disabled={busy || !password}>解锁</Button>
          </form>
        ) : status && !status.repository ? (
          <div className="space-y-3">
            <strong>首次设置 · 保存恢复文件</strong>
            <p className={hint}>
              服务器不会保存恢复私钥，丢失文件将无法解密历史备份。请在 10
              分钟内重新选择下载的文件完成核对，浏览器只提交文件摘要。
            </p>
            <Button disabled={busy} onClick={() => action(download)}>
              {downloaded ? "重新生成恢复文件" : "下载恢复文件"}
            </Button>
            {downloaded && (
              <label className="block">
                选择刚下载的恢复文件
                <Input
                  type="file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void action(() => activate(file));
                    e.target.value = "";
                  }}
                />
              </label>
            )}
          </div>
        ) : (
          status && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/50 p-3">
                <div>
                  <span className="flex items-center gap-1.5 font-medium">
                    <ShieldCheck className="size-4 text-emerald-600" />
                    已加密 · {enabled.length} 个目标启用
                  </span>
                  <p className={hint}>
                    {enabled.filter((t) => t.error).length} 个异常 ·{" "}
                    {targets.reduce((a, t) => a + t.count, 0)} 个版本
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !enabled.length}
                  onClick={() => run()}
                >
                  立即全部备份
                </Button>
              </div>
              {targets.map((t) => (
                <section
                  key={t.id}
                  className="min-w-0 space-y-2 rounded-xl border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <HardDrive className="size-4 shrink-0 text-muted-foreground" />
                      <span className="break-all">{t.config.name}</span>
                    </span>
                    <span
                      className={
                        "text-xs " +
                        (!t.config.enabled
                          ? "text-muted-foreground"
                          : t.error
                            ? "text-destructive"
                            : "text-emerald-700")
                      }
                    >
                      {!t.config.enabled
                        ? "已暂停"
                        : t.busy
                          ? "执行中"
                          : t.error
                            ? "异常"
                            : t.pending
                              ? "等待备份"
                              : t.last
                                ? "正常"
                                : "已启用"}
                    </span>
                  </div>
                  <p className={hint}>
                    {t.config.type === "s3" ? "S3" : "WebDAV"} ·{" "}
                    {scheduleName(t.config)}
                  </p>
                  <p className={hint}>
                    {t.last
                      ? "最近成功 " +
                        date(t.last.at) +
                        " · 上传 " +
                        bytes(t.last.uploaded)
                      : "尚无成功记录"}
                  </p>
                  {t.next_run && t.config.enabled && (
                    <p className={hint}>下次定时 {date(t.next_run)}</p>
                  )}
                  {t.error && (
                    <p className="text-xs text-destructive">
                      {t.error}{" "}
                      {t.retry_at && t.config.enabled && date(t.retry_at)}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!t.config.enabled || busy || t.busy}
                      onClick={() => run(t.id)}
                    >
                      {t.error ? "重试" : "立即备份"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => showHistory(history === t.id ? "" : t.id)}
                    >
                      历史版本 ({t.count})
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEdit(edit === t.id ? "" : t.id)}
                    >
                      设置
                    </Button>
                  </div>
                  {history === t.id && <History request={request} target={t} />}
                  {edit === t.id && (
                    <EditTarget
                      request={request}
                      item={t}
                      update={refresh}
                      close={() => setEdit("")}
                    />
                  )}
                </section>
              ))}
              {edit === "new" ? (
                <EditTarget
                  request={request}
                  close={() => setEdit("")}
                  update={refresh}
                />
              ) : (
                <Button variant="outline" onClick={() => setEdit("new")}>
                  <Plus />
                  添加备份目标
                </Button>
              )}
              <details className="space-y-2 [overflow-wrap:anywhere] rounded-lg bg-muted/40 p-3 text-xs leading-relaxed">
                <summary className="cursor-pointer font-medium">
                  加密与恢复说明
                </summary>
                <p>
                  密钥指纹 {status.fingerprint} · 本地暂存上限{" "}
                  {bytes(status.limit)}
                </p>
                <p>仓库 eir-backup/{status.repository}/</p>
                <p>
                  请保留整个目录，包括所有共享数据块。使用独立工具和离线恢复文件在新环境中校验、恢复，部署环境和备份目标需要重新配置。
                </p>
                <code className="block">
                  eir-backup verify --config storage.yaml --identity
                  eir-recovery.key --snapshot 版本ID
                </code>
                <p>
                  校验成功后可在「历史版本」登记回执。恢复请用 restore
                  并指定新目录和空数据库。
                </p>
              </details>
            </>
          )
        )}
        {(error || notice) && (
          <p role="status" className="break-words text-sm">
            {error || notice}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
