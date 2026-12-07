import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ImagePlus } from "lucide-react";
import type { Row } from "./api";
import { date, isOffline } from "./api";
import { Button } from "./components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./components/ui/dialog";
import {
  AIRequestError,
  aiRequest,
  errorMessage,
  fieldClass,
  serviceNames,
} from "./aiSettings";
import type { ServiceConfig, ServiceRole } from "./aiSettings";
import { metricNames, palettes, renderPoster } from "./aiPoster";
import type {
  PosterAnalysis,
  PosterSize,
  PosterStyle,
  ShareMetric,
} from "./aiPoster";

interface Scope {
  member: string;
  from?: string;
  to?: string;
}
export function AIShareButton({
  members,
  member,
  query,
}: {
  members: Row[];
  member: string;
  query: URLSearchParams;
}) {
  const [scope, setScope] = useState<Scope>();
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-9"
        disabled={!members.length || isOffline()}
        onClick={() => {
          setScope({
            member,
            from: query.get("from") || undefined,
            to: query.get("to") || undefined,
          });
        }}
      >
        <ImagePlus />
        AI 生图分享
      </Button>
      {scope && (
        <ShareDialog
          scope={scope}
          members={members}
          close={() => setScope(undefined)}
        />
      )}
    </>
  );
}
function ShareDialog({
  scope,
  members,
  close,
}: {
  scope: Scope;
  members: Row[];
  close: () => void;
}) {
  const [member, setMember] = useState(scope.member),
    [metrics, setMetrics] = useState<ShareMetric[]>([
      "weight",
      "body_fat",
      "bmi",
    ]);
  const [style, setStyle] = useState<PosterStyle>("清透水彩"),
    [size, setSize] = useState<PosterSize>("phone");
  const [models, setModels] = useState({ text: "", image: "" }),
    [choices, setChoices] = useState({
      text: [] as string[],
      image: [] as string[],
    });
  const [config, setConfig] = useState<ServiceConfig[]>(),
    [error, setError] = useState("");
  const [stage, setStage] = useState(""),
    [draft, setDraft] = useState<PosterAnalysis>();
  const [art, setArt] = useState(""),
    [result, setResult] = useState<{ file: File; url: string }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    async function init() {
      const services = await aiRequest<ServiceConfig[]>(
        "services",
        "GET",
        undefined,
        ctl.signal,
      );
      setConfig(services);
      for (const c of services) {
        setModels((prev) => ({ ...prev, [c.role]: c.model }));
        if (c.model)
          void aiRequest<string[]>(
            "services/" + c.role + "/models",
            "POST",
            {},
            ctl.signal,
          )
            .then((list) => setChoices((prev) => ({ ...prev, [c.role]: list })))
            .catch((e) => {
              if (!ctl.signal.aborted)
                setError(
                  serviceNames[c.role] +
                    "列表加载失败，可使用已配置的模型。" +
                    errorMessage(e),
                );
            });
      }
    }
    init().catch((e) => {
      if (!ctl.signal.aborted) setError(errorMessage(e));
    });
    return () => {
      ctl.abort();
      active.current?.abort();
    };
  }, []);
  useEffect(
    () => () => {
      if (result) URL.revokeObjectURL(result.url);
    },
    [result],
  );
  const range =
    scope.from || scope.to
      ? (scope.from ? date(scope.from) : "最早记录") +
        " 至 " +
        (scope.to ? date(Date.parse(scope.to) - 1) : "现在")
      : "全部时间";
  const ready = models.text && models.image;
  const reset = () => {
    setDraft(undefined);
    setArt("");
    setResult(undefined);
    setError("");
  };
  async function generate() {
    if (active.current) return;
    const ctl = new AbortController();
    active.current = ctl;
    setError("");
    try {
      let analysis = draft,
        image = art;
      if (!analysis) {
        setStage("正在分析测量记录…");
        analysis = await aiRequest<PosterAnalysis>(
          "analysis",
          "POST",
          {
            from: scope.from,
            to: scope.to,
            member_id: member,
            metrics,
            style,
            size,
            text_model: models.text,
            image_model: models.image,
          },
          ctl.signal,
        );
        setDraft(analysis);
      }
      if (!image) {
        setStage("正在生成插画…");
        image = (
          await aiRequest<{ image: string }>(
            "image",
            "POST",
            { draft_id: analysis.draft_id },
            ctl.signal,
          )
        ).image;
        setArt(image);
      }
      setStage("正在排版海报…");
      const blob = await renderPoster(
        image,
        size,
        style,
        range,
        metrics,
        analysis,
      );
      if (ctl.signal.aborted) return;
      setResult({
        file: new File([blob], "Eir-健康手记.png", { type: "image/png" }),
        url: URL.createObjectURL(blob),
      });
    } catch (e) {
      if (!ctl.signal.aborted) {
        setError(errorMessage(e));
        if (e instanceof AIRequestError && e.status === 410) {
          setDraft(undefined);
          setArt("");
        }
      }
    } finally {
      active.current = null;
      if (!ctl.signal.aborted) setStage("");
    }
  }
  const completed = result ? 3 : art ? 2 : draft ? 1 : 0;
  const canShare = result && navigator.canShare?.({ files: [result.file] });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>AI 生图分享</DialogTitle>
        <DialogDescription>{range} · 上海时间</DialogDescription>
        {(stage || draft || result) && (
          <div className="grid gap-1 text-sm" role="status">
            <span>{stage || (result ? "海报已生成" : "等待重试")} · 已完成 {completed}/3 步</span>
            <progress className="h-2 w-full accent-primary" max={3} value={completed}
              aria-label="分享图生成进度" />
          </div>
        )}
        {result ? (
          <>
            <img
              className="mx-auto max-h-[55dvh] rounded-lg border"
              src={result.url}
              alt="生成的健康手记分享图"
            />
            <div className="flex flex-wrap gap-2">
              {canShare && (
                <Button
                  onClick={async () => {
                    try {
                      await navigator.share({ files: [result.file] });
                    } catch (e) {
                      if (!(
                        e instanceof DOMException && e.name === "AbortError"
                      ))
                        setError(errorMessage(e));
                    }
                  }}
                >
                  分享图片
                </Button>
              )}
              <Button variant={canShare ? "outline" : "default"} asChild>
                <a href={result.url} download={result.file.name}>
                  下载 PNG
                </a>
              </Button>
              <Button variant="ghost" onClick={reset}>
                重新选择
              </Button>
            </div>
          </>
        ) : (
          <>
            <fieldset
              disabled={!!stage}
              className="grid min-w-0 gap-4"
              onChange={reset}
            >
              <label className="grid gap-1 text-sm">
                成员
                <select
                  className={fieldClass}
                  aria-label="成员"
                  value={member}
                  onChange={(e) => setMember(e.target.value)}
                >
                  <option value="" disabled>
                    选择一位成员
                  </option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset>
                <legend className="mb-2 text-sm">分享指标</legend>
                <div className="grid grid-cols-3 gap-2">
                  {(Object.keys(metricNames) as ShareMetric[]).map((k) => (
                    <label
                      key={k}
                      className="flex items-center gap-2 rounded-md border px-2 py-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={metrics.includes(k)}
                        onChange={(e) =>
                          setMetrics(
                            e.target.checked
                              ? [...metrics, k]
                              : metrics.filter((m) => m !== k),
                          )
                        }
                      />
                      {metricNames[k]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1 text-sm">
                  画布尺寸
                  <select
                    className={fieldClass}
                    aria-label="画布尺寸"
                    value={size}
                    onChange={(e) => setSize(e.target.value as PosterSize)}
                  >
                    <option value="phone">iPhone 14 Pro 竖图</option>
                    <option value="square">正方形</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  插画风格
                  <select
                    className={fieldClass}
                    aria-label="插画风格"
                    value={style}
                    onChange={(e) => setStyle(e.target.value as PosterStyle)}
                  >
                    {Object.keys(palettes).map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              </div>
              {ready ? (
                <details>
                  <summary className="cursor-pointer text-sm">模型选择</summary>
                  <div className="mt-2 grid min-w-0 gap-2">
                    {(["text", "image"] as ServiceRole[]).map((role) => (
                      <label key={role} className="grid gap-1 text-sm">
                        {serviceNames[role]}
                        <select
                          className={fieldClass}
                          value={models[role]}
                          onChange={(e) =>
                            setModels({ ...models, [role]: e.target.value })
                          }
                        >
                          {[...new Set([models[role], ...choices[role]])].map(
                            (m) => (
                              <option key={m}>{m}</option>
                            ),
                          )}
                        </select>
                      </label>
                    ))}
                  </div>
                </details>
              ) : (
                config && (
                  <p className="text-sm">
                    请先在
                    <Link className="underline" to="/settings">
                      系统管理
                    </Link>
                    中配置分析和生图服务。
                  </p>
                )
              )}
            </fieldset>
            <p className="text-xs leading-5 text-muted-foreground">
              生成时，所选成员在此期间的勾选指标记录将发送给分析和生图服务。性别和测量时的年龄仅供分析模型选择关注指标。分享图隐藏姓名和年龄。
            </p>
            <Button
              disabled={!!stage || !ready || !member || !metrics.length}
              onClick={generate}
            >
              {stage ? "生成中…" : (art ? "重试排版" : draft ? "重试生图" : "生成分享图")}
            </Button>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
