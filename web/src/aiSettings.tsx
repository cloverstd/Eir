import { useEffect, useState } from "react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";

export type ServiceRole = "text" | "image";
export interface ServiceConfig {
  role: ServiceRole;
  base_url: string;
  model: string;
  has_key: boolean;
  extra_prompt: string;
  reasoning_effort: string;
  temperature: number | null;
  top_p: number | null;
}
export const serviceNames = { text: "分析模型", image: "生图模型" };
export const fieldClass =
  "w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm";
export class AIRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function aiRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/v1/ai/" + path, {
    method,
    signal,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw new AIRequestError(
      res.status,
      (await res.json().catch(() => ({}))).error || "AI 服务请求失败",
    );
  return res.status === 204 ? (undefined as T) : res.json();
}
export function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : "请求失败，请重试";
}

function ServiceForm({ config }: { config: ServiceConfig }) {
  const [base, setBase] = useState(config.base_url),
    [key, setKey] = useState("");
  const [saved, setSaved] = useState(config);
  const [model, setModel] = useState(config.model),
    [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [prompt, setPrompt] = useState(config.extra_prompt ?? "");
  const [effort, setEffort] = useState(config.reasoning_effort ?? "");
  const [temperature, setTemperature] = useState(config.temperature?.toString() ?? "");
  const [topP, setTopP] = useState(config.top_p?.toString() ?? "");
  async function submit(save: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const payload = { base_url: base.trim(), api_key: key, model: model.trim(),
        extra_prompt: prompt.trim(),
        ...(config.role === "text" && {
          reasoning_effort: effort,
          temperature: temperature === "" ? null : Number(temperature),
          top_p: topP === "" ? null : Number(topP),
        }),
      };
      if (save) {
        await aiRequest("services/" + config.role, "PUT", payload);
        setSaved({
          ...saved,
          base_url: payload.base_url,
          model: payload.model,
          has_key: !!key || saved.has_key,
        });
        setKey("");
        setMessage("已保存");
      } else {
        const list = await aiRequest<string[]>(
          "services/" + config.role + "/models",
          "POST",
          payload,
        );
        setModels(list);
        setModel(model || list[0] || "");
        setMessage(list.length ? "" : "服务未返回可用模型");
      }
    } catch (err) {
      setMessage(errorMessage(err) + (save ? "" : "。也可手动填写模型 ID 后保存。"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset
      disabled={busy}
      className="min-w-0 space-y-3 rounded-lg border p-4"
    >
      <legend className="px-1 font-medium">{serviceNames[config.role]}</legend>
      <label className="grid gap-1 text-sm">
        API Base URL
        <Input
          type="url"
          value={base}
          placeholder="https://api.example.com/v1"
          onChange={(e) => {
            setBase(e.target.value);
            setModels([]);
            setModel("");
            setMessage("");
          }}
        />
      </label>
      <label className="grid gap-1 text-sm">
        API 密钥
        <Input
          type="password"
          autoComplete="new-password"
          value={key}
          placeholder={
            saved.has_key ? "已设置，留空保留" : "无鉴权的服务可留空"
          }
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <div className="flex items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1 text-sm">
          默认模型
          <Input
            list={config.role + "-model-options"}
            value={model}
            placeholder="输入或选择模型 ID"
            onChange={(e) => setModel(e.target.value)}
          />
          <datalist id={config.role + "-model-options"}>
            {models.map((m) => <option key={m} value={m} />)}
          </datalist>
        </label>
        <Button
          variant="outline"
          disabled={!base.trim()}
          onClick={() => submit(false)}
        >
          加载模型
        </Button>
      </div>
      <label className="grid gap-1 text-sm">
        {serviceNames[config.role]}额外提示词
        <textarea className={fieldClass} rows={3} value={prompt}
          placeholder={config.role === "text" ? "例如：优先描述持续出现的变化" : "例如：使用柔和的自然光"}
          onChange={(e) => setPrompt(e.target.value)} />
      </label>
      {config.role === "text" && (
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm">
            深度思考（推理强度）
            <select className={fieldClass} value={effort} onChange={(e) => setEffort(e.target.value)}>
              <option value="">模型默认</option>
              {["none", "minimal", "low", "medium", "high", "xhigh"].map((v) => <option key={v}>{v}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1 text-sm">温度（0–2）
              <Input type="number" min="0" max="2" step="any" placeholder="模型默认" value={temperature} onChange={(e) => setTemperature(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm">Top P（0–1）
              <Input type="number" min="0" max="1" step="any" placeholder="模型默认" value={topP} onChange={(e) => setTopP(e.target.value)} />
            </label>
          </div>
        </div>
      )}
      <Button
        size="sm"
        disabled={!model.trim() || !base.trim()}
        onClick={() => submit(true)}
      >
        保存配置
      </Button>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </fieldset>
  );
}
export function AISettings() {
  const [configs, setConfigs] = useState<ServiceConfig[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    aiRequest<ServiceConfig[]>("services", "GET", undefined, ctl.signal)
      .then(setConfigs)
      .catch((e) => {
        if (!ctl.signal.aborted) setError(errorMessage(e));
      });
    return () => ctl.abort();
  }, []);
  return (
    <section className="health-card space-y-4 border bg-card p-4">
      <h2 className="text-lg font-semibold">AI 服务</h2>
      {error && <p role="alert">{error}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {configs.map((c) => (
          <ServiceForm key={c.role} config={c} />
        ))}
      </div>
    </section>
  );
}
