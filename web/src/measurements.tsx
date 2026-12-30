import { AIShareButton } from "./aiShare";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import {
  Activity,
  ArrowDownToLine,
  HeartPulse,
  Scale,
  Droplets,
  Droplet,
  LoaderCircle,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
} from "lucide-react";
import { exportLocalMeasurements } from "./offlineData";
import { api, date, number, isOffline } from "./api";
import type { Row } from "./api";
import { useResource } from "./realtime";
import { useQueryState } from "./routing";
import { measurementCorrection, measurementQuery } from "./domain";
import { shanghaiDay } from "./dateDomain";
import { healthQuery, loadObservationSeries } from "./healthDomain";
import { ManualRecordDialog } from "./manualRecord";
import { glucoseTiming, meals } from "./glucoseDomain";
import {
  bodyFatStatus,
  bodyFatValue,
  scaleProfile,
  deviceLabel,
} from "./bodyDomain";
import {
  applyZoom,
  loadSeries,
  metricSeries,
  familyMetricSeries,
  missingWeightHeight,
  referenceFor,
  referenceDescription,
  zoomRange,
} from "./chartDomain";
import type { Metric, TimeRange } from "./chartDomain";
import { metricTheme } from "./lib/metricTheme";
import { TimeSeriesChart } from "./components/TimeSeriesChart";
import { InfoTip } from "./components/InfoTip";
import { SelectField, CheckboxField, Empty } from "./components/forms";
import { Button } from "./components/ui/button";
import { DateRangePicker } from "./components/DatePicker";
import { Textarea } from "./components/ui/textarea";
import { Label } from "./components/ui/label";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "./components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./components/ui/dialog";
import { Alert, AlertDescription } from "./components/ui/alert";
import { Skeleton } from "./components/ui/skeleton";
import { Badge } from "./components/ui/badge";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "./components/ui/pagination";

type Props = {
  mode: "overview" | "data" | "body";
  members: Row[];
  devices: Row[];
  revision: number;
  busy: boolean;
  action: (fn: () => Promise<unknown>, message?: string) => Promise<void>;
};
const titles: Record<Metric, string> = {
  weight: "体重",
  body_fat: "估算体脂率",
  blood_pressure: "血压",
  pulse: "脉搏",
  waist: "腰围",
  blood_glucose: "血糖",
};
const units: Record<Metric, string> = {
  weight: "kg",
  body_fat: "%",
  blood_pressure: "mmHg",
  pulse: "次/分",
  waist: "cm",
  blood_glucose: "mmol/L",
};
const bmiAxis = { name: "BMI", unit: "kg/m²" };
const icons = {
  weight: Scale,
  body_fat: Droplets,
  blood_pressure: HeartPulse,
  pulse: Activity,
  waist: Ruler,
  blood_glucose: Droplet,
};
const deviceMetrics: Metric[] = [
  "weight",
  "body_fat",
  "blood_pressure",
  "pulse",
];
const allMetrics: Metric[] = [...deviceMetrics, "waist", "blood_glucose"];

function useManualOverview(
  kind: "waist" | "blood_glucose",
  scopeKey: string | null,
  member: string,
  query: string,
  revision: number,
) {
  const curves = useResource<Row[]>(
    scopeKey ? kind + "-series:" + scopeKey : null,
    (signal) =>
      loadObservationSeries(query, (path) =>
        api(path, "GET", undefined, signal),
      ),
    [],
    revision,
  );
  const latestQuery = new URLSearchParams({
    member_id: member,
    kind,
    page_size: "1",
  });
  const latest = useResource<Row[]>(
    scopeKey && member ? "manual-latest:" + latestQuery : null,
    async (signal) => {
      const result = await api(
        "health/observations?" + latestQuery,
        "GET",
        undefined,
        signal,
      );
      return result.items.map((row: Row) => ({ ...row, metric: kind }));
    },
    [],
    revision,
  );
  return { curves, latest };
}

function LatestCards({
  items,
  metrics,
  loading,
  unavailable,
}: {
  items: Row[];
  metrics: Metric[];
  loading: Metric[];
  unavailable: Metric[];
}) {
  return (
    <div
      className={`grid grid-cols-2 gap-3 sm:gap-3.5 ${metrics.length === 6 ? "sm:grid-cols-3 xl:grid-cols-6" : ""}`}
    >
      {metrics.map((metric) => {
        const row = items.find((item) => item.metric === metric),
          Icon = icons[metric],
          theme = metricTheme[metric];
        return (
          <Card
            key={metric}
            className="health-card gap-3 py-4 transition-shadow hover:shadow-md"
          >
            <CardHeader className="flex flex-row items-center justify-between gap-2 px-4">
              <CardDescription className="text-xs font-medium text-muted-foreground">
                {titles[metric]}
              </CardDescription>
              <span
                className={`flex size-8 shrink-0 items-center justify-center rounded-xl ${theme.iconBg} ${theme.iconText}`}
              >
                <Icon className="size-4" />
              </span>
            </CardHeader>
            <CardContent className="space-y-1.5 px-4">
              {loading.includes(metric) ? (
                <Skeleton className="h-9 w-24 rounded-lg" />
              ) : (
                <div className="flex flex-wrap items-baseline gap-x-1.5">
                  <span className="text-2xl font-bold tracking-tight tabular-nums text-foreground sm:text-[1.75rem]">
                    {row
                      ? metric === "blood_pressure"
                        ? `${number(row.value, 0)}/${number(row.value_secondary, 0)}`
                        : metric === "blood_glucose"
                          ? row.value
                          : number(row.value, metric === "weight" ? 2 : 1)
                      : "—"}
                  </span>
                  <span className="text-xs font-medium text-muted-foreground">
                    {units[metric]}
                  </span>
                </div>
              )}
              {metric === "blood_glucose" && row && (
                <p className="text-xs text-muted-foreground">
                  {glucoseTiming(row).name}
                  {row.meal && ` · ${meals[row.meal]}`}
                </p>
              )}
              <p className="truncate text-[11px] leading-5 text-muted-foreground">
                {row
                  ? date(row.measured_at)
                  : loading.includes(metric)
                    ? "正在加载…"
                    : unavailable.includes(metric)
                      ? "暂时无法读取"
                      : "暂无有效测量"}
              </p>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function MetricPlot({
  metric,
  rows,
  member,
  overview = false,
  showMemberName = true,
  familyMembers,
  range,
  domain,
  error,
}: {
  metric: Metric;
  rows: Row[];
  member: Row;
  overview?: boolean;
  showMemberName?: boolean;
  familyMembers?: Row[];
  range?: TimeRange;
  domain?: TimeRange;
  error?: string;
}) {
  const Icon = icons[metric];
  const theme = metricTheme[metric];
  const series = useMemo(
    () =>
      familyMembers
        ? familyMetricSeries(rows, metric, familyMembers)
        : metricSeries(rows, metric),
    [rows, metric, familyMembers],
  );
  const reference = useMemo(
    () => (familyMembers ? undefined : referenceFor(metric, member)),
    [metric, member, familyMembers],
  );
  const referenceHint = (
    <>
      {metric === "blood_glucose" ? (
        <p>
          {familyMembers
            ? "颜色区分成员，各测量时段单独连线。"
            : "颜色区分空腹、餐前和餐后 1、2、3 小时。"}
          在血糖数据页选择空腹或餐后 2 小时，可查看成人参考带。
        </p>
      ) : metric === "waist" ? (
        <p>
          手动记录的腰围，单位 cm。
          {familyMembers
            ? "颜色区分成员；选择成员后可查看最新腰围。"
            : "按实际测量时间展示原始记录。"}
        </p>
      ) : familyMembers ? (
        <p>
          颜色区分成员。
          {metric !== "body_fat" && "血压实线为收缩压，虚线为舒张压。"}
          选择成员后可查看个人参考范围和最新读数。
        </p>
      ) : reference ? (
        <>
          <a
            href={reference.url}
            target="_blank"
            rel="noreferrer"
            className="underline decoration-dotted underline-offset-4"
          >
            {reference.label}
            {reference.upperExclusive
              ? ` · ${referenceDescription(reference, units[metric])}`
              : ` · ${number(reference.band[0])}–${number(reference.band[1])} ${units[metric]}`}
          </a>
          <p>依据成员当前资料 · {reference.source}</p>
        </>
      ) : (
        <p>成员资料不足或不在成人参考适用范围，暂不显示参考带。</p>
      )}
      {metric === "body_fat" && (
        <p>
          估算体脂率实线对应左轴（%），BMI 虚线对应右轴（kg/m²）。缺测保持断点。
        </p>
      )}
    </>
  );
  return (
    <Card className="health-card min-w-0 gap-2 py-4 sm:py-5">
      <CardHeader className="flex flex-row items-center justify-between gap-2 px-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`flex size-8 shrink-0 items-center justify-center rounded-xl ${theme.iconBg} ${theme.iconText}`}
          >
            <Icon className="size-4" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <CardTitle className="text-sm font-semibold tracking-tight">
              {titles[metric]}趋势
            </CardTitle>
            {!overview && (
              <CardDescription className="truncate text-xs">
                {member.name} · {units[metric]} · 原始测量
              </CardDescription>
            )}
          </div>
        </div>
        {overview && (
          <InfoTip label={`${titles[metric]}参考说明`}>{referenceHint}</InfoTip>
        )}
      </CardHeader>
      <CardContent className="min-w-0 px-2.5 sm:px-4">
        {series.some((s) => s.data.some((p) => p[1] !== null)) ? (
          <TimeSeriesChart
            series={series}
            unit={units[metric]}
            label={`${familyMembers ? "全员" : showMemberName ? `${member.name}的` : ""}${titles[metric]}趋势`}
            memberName={showMemberName ? member.name : undefined}
            reference={reference}
            missingHeight={!familyMembers && missingWeightHeight(metric, member)}
            range={range}
            domain={domain}
            individualReadings={metric === "blood_glucose"}
            showExtrema={metric === "weight"}
            highlightWeekendsAndHolidays={metric === "weight"}
            rightAxis={metric === "body_fat" ? bmiAxis : undefined}
            accentColor={familyMembers ? undefined : theme.chartColor}
          />
        ) : (
          <div className="p-3">
            <Empty>
              {error
                ? `${titles[metric]}数据暂时无法读取，请稍后重试`
                : `当前时间范围暂无有效${titles[metric]}数据`}
            </Empty>
          </div>
        )}
      </CardContent>
      {!overview && (
        <div className="space-y-1 border-t border-border/50 px-4 pt-3 text-xs leading-5 text-muted-foreground sm:px-5">
          {referenceHint}
        </div>
      )}
    </Card>
  );
}

export function MeasurementsPage({
  mode,
  members,
  devices,
  revision,
  busy,
  action,
}: Props) {
  const overview = mode === "overview",
    body = mode === "body",
    kind = body ? "body_composition" : "blood_pressure";
  const resets = ["page", "zoom_from", "zoom_to"];
  const [member, setMember] = useQueryState("member_id", "", resets),
    [device, setDevice] = useQueryState("device_id", "", resets);
  const [period, setPeriod] = useQueryState(
      "period",
      overview ? "30" : "all",
      resets,
    ),
    [from, setFrom] = useQueryState("from", "", resets),
    [to, setTo] = useQueryState("to", "", resets);
  const [unassigned, setUnassigned] = useQueryState(
      "unassigned",
      false,
      resets,
    ),
    [page, setPage] = useQueryState("page", 1);
  const [zoomFrom, setZoomFrom] = useQueryState("zoom_from", "", ["page"]),
    [zoomTo, setZoomTo] = useQueryState("zoom_to", "", ["page"]);
  const range = zoomRange(zoomFrom, zoomTo);
  const familyOverview = overview && !member;
  const [editing, setEditing] = useState<Row | null>(null);
  const [recording, setRecording] = useState<"waist" | "blood_glucose" | null>(
    null,
  );
  // The rolling boundary is stable while paging, and advances on data refresh.
  const now = useMemo(() => Date.now(), [period, revision]);
  const scope = {
    member,
    device: overview ? "" : device,
    unassigned: overview ? false : unassigned,
    period,
    from,
    to,
    group: "day",
    page: 1,
  };
  // A rolling window advancing during sync is a refresh of the same selection.
  // Only filter changes should discard the previous result and reset the charts.
  const scopeKey = JSON.stringify([mode, scope]);
  const query = measurementQuery({ ...scope, kind }, now);
  const seriesQuery = new URLSearchParams(query);
  seriesQuery.delete("page");
  seriesQuery.delete("page_size");
  const latestQuery = new URLSearchParams();
  if (member) latestQuery.set("member_id", member);
  if (!overview) latestQuery.set("kind", kind);
  if (!overview && device) latestQuery.set("device_id", device);
  if (!overview && unassigned) latestQuery.set("unassigned", "true");
  const latest = useResource<Row[]>(
    familyOverview ? null : "latest:" + latestQuery,
    async (signal) =>
      (
        await api(
          "measurements/latest?" + latestQuery,
          "GET",
          undefined,
          signal,
        )
      ).items,
    [],
    revision,
  );
  const curves = useResource<Row[]>(
    "series:" + scopeKey,
    async (signal) => {
      const read = (path: string) => api(path, "GET", undefined, signal);
      const first = await loadSeries(seriesQuery.toString(), read);
      if (!overview) return first;
      const second = new URLSearchParams(seriesQuery);
      second.set("kind", "body_composition");
      return first.concat(await loadSeries(second.toString(), read));
    },
    [],
    revision,
  );
  const manualQuery = (metric: string) =>
    healthQuery(member, metric, 1, from, to, "day", "", period, now);
  const { curves: waistCurves, latest: waistLatest } = useManualOverview(
    "waist",
    overview ? scopeKey : null,
    member,
    manualQuery("waist"),
    revision,
  );
  const { curves: glucoseCurves, latest: glucoseLatest } = useManualOverview(
    "blood_glucose",
    overview ? scopeKey : null,
    member,
    manualQuery("blood_glucose"),
    revision,
  );
  const tableQuery = new URLSearchParams(applyZoom(query, range));
  tableQuery.set("page", String(page));
  const table = useResource<{ items: Row[]; total: number }>(
    overview ? null : `table:${scopeKey}:${page}:${zoomFrom}:${zoomTo}`,
    (signal) => api("measurements?" + tableQuery, "GET", undefined, signal),
    { items: [], total: 0 },
    revision,
  );
  const filteredMembers = member
    ? members.filter((m) => m.id === member)
    : members;
  const groups =
    !overview && unassigned
      ? [{ id: null, name: "待归属测量" }]
      : filteredMembers;
  const pending =
    !overview &&
    !unassigned &&
    !member &&
    (curves.data.some((row) => row.member_id == null) ||
      latest.data.some((row) => row.member_id == null));
  const displayGroups = pending
    ? [...groups, { id: null, name: "待归属测量" }]
    : groups;
  const metrics: Metric[] = overview
    ? allMetrics
    : body
      ? ["weight", "body_fat"]
      : ["blood_pressure", "pulse"];
  const memberIDs = new Set(members.map((m) => m.id));
  const plotRows = useMemo(
    () =>
      overview
        ? curves.data.concat(waistCurves.data, glucoseCurves.data)
        : curves.data,
    [overview, curves.data, waistCurves.data, glucoseCurves.data],
  );
  const latestRows = overview
    ? latest.data.concat(waistLatest.data, glucoseLatest.data)
    : latest.data;
  const loadingMetrics: Metric[] = [
    ...(!latest.loaded && latest.loading ? deviceMetrics : []),
    ...(!glucoseLatest.loaded && glucoseLatest.loading
      ? ["blood_glucose" as const]
      : []),
    ...(!waistLatest.loaded && waistLatest.loading ? ["waist" as const] : []),
  ];
  const unavailableMetrics: Metric[] = [
    ...(latest.error ? deviceMetrics : []),
    ...(glucoseLatest.error ? ["blood_glucose" as const] : []),
    ...(waistLatest.error ? ["waist" as const] : []),
  ];
  const curveResource = (metric: Metric) =>
    metric === "waist"
      ? waistCurves
      : metric === "blood_glucose"
        ? glucoseCurves
        : curves;
  const times = plotRows
    .filter((row) => !familyOverview || memberIDs.has(row.member_id))
    .map((row) => Date.parse(row.measured_at));
  const min = times.reduce((a, b) => Math.min(a, b), Infinity),
    max = times.reduce((a, b) => Math.max(a, b), -Infinity);
  const domain = Number.isFinite(min)
    ? { from: min, to: max > min ? max : min + 60000 }
    : undefined;
  const error =
    latest.error ||
    curves.error ||
    table.error ||
    glucoseCurves.error ||
    glucoseLatest.error ||
    waistCurves.error ||
    waistLatest.error;
  const datePicker = (
    <DateRangePicker
      period={range ? "custom" : period}
      from={range ? shanghaiDay(range.from) : from}
      to={range ? shanghaiDay(range.to) : to}
      className={overview ? "w-full min-w-36 sm:w-52 sm:min-w-0" : undefined}
      onChange={(value) => {
        setPeriod(value.period);
        setFrom(value.from);
        setTo(value.to);
      }}
    />
  );

  const resolveDeviceLabel = (row: Row) => {
    const found = devices.find((d) => d.id === row.device_id);
    return found ? deviceLabel(found) : row.device_name;
  };

  return (
    <div className="space-y-5">
      {overview && recording && (
        <ManualRecordDialog
          kind={recording}
          members={members}
          member={member}
          busy={busy}
          action={action}
          onClose={() => setRecording(null)}
        />
      )}
      {overview && (
        <div className="health-card flex flex-col gap-3 border bg-card p-3 sm:p-3.5 xl:flex-row xl:items-center xl:justify-between">
          <Tabs
            className="min-w-0 flex-1"
            value={member || "all"}
            onValueChange={(value) => {
              setMember(value === "all" ? "" : value);
              setUnassigned(false);
            }}
          >
            <div className="no-scrollbar max-w-full overflow-x-auto">
              <TabsList className="h-10 w-max rounded-xl bg-muted/80 p-1">
                <TabsTrigger
                  value="all"
                  className="rounded-lg px-4 text-xs sm:px-5 sm:text-sm"
                >
                  全员
                </TabsTrigger>
                {members.map((m) => (
                  <TabsTrigger
                    key={m.id}
                    value={m.id}
                    className="rounded-lg px-4 text-xs sm:px-5 sm:text-sm"
                  >
                    {m.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          </Tabs>
          <div className="flex flex-wrap items-center gap-2 xl:shrink-0">
            <div className="min-w-36 flex-1 sm:flex-none">{datePicker}</div>
            <AIShareButton
              members={members}
              member={member}
              query={tableQuery}
            />
            {member && members.some((m) => m.id === member) && (
              <Button variant="outline" size="sm" className="h-9" asChild>
                <Link to={`/waist?member_id=${member}`}>
                  查看腰围历史
                </Link>
              </Button>
            )}
            <Button
              size="sm"
              className="h-9 shrink-0 rounded-xl shadow-xs"
              disabled={busy || !members.length}
              onClick={() => setRecording("waist")}
            >
              <Ruler className="size-4" />
              记录腰围
            </Button>
            <Button
              size="sm"
              className="h-9 shrink-0 rounded-xl shadow-xs"
              disabled={busy || !members.length}
              onClick={() => setRecording("blood_glucose")}
            >
              <Droplet className="size-4" />
              记录血糖
            </Button>
            <InfoTip label="概览说明">
              <p>
                全员按指标对比各成员曲线；选择成员后，读数卡显示最新设备测量、腰围和血糖及实际测量时间，不受图表时间范围影响。
              </p>
              <p>
                新测量自动同步。趋势保留原始测量点，通过时间选择器切换查看范围。
              </p>
              <p>所有测量时间以上海时间（Asia/Shanghai）显示。</p>
              {range && (
                <p>
                  当前视野：{date(range.from)} — {date(range.to)}
                </p>
              )}
            </InfoTip>
            {((curves.loading && !curves.loaded) ||
              (glucoseCurves.loading && !glucoseCurves.loaded) ||
              (waistCurves.loading && !waistCurves.loaded)) && (
              <span className="flex size-5 shrink-0 items-center justify-center">
                <LoaderCircle
                  className="size-4 animate-spin text-primary"
                  role="status"
                  aria-label="正在加载完整历史"
                />
              </span>
            )}
          </div>
        </div>
      )}
      {(!overview || range) && (
        <div
          className={
            overview
              ? "flex flex-wrap items-center gap-2"
              : "health-card border bg-card p-4"
          }
        >
          {!overview && (
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <SlidersHorizontal className="size-3.5" />
                筛选条件
              </span>
              <span
                className="text-xs text-muted-foreground"
                aria-live="polite"
              >
                {curves.loading
                  ? "正在加载完整历史…"
                  : `${curves.data.length} 个测量点`}
              </span>
            </div>
          )}
          <div className="grid grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap">
            {!overview && (
              <>
                <Label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground sm:w-44">
                  家庭成员
                  <SelectField
                    value={member}
                    onChange={(e) => {
                      setMember(e.target.value);
                      setUnassigned(false);
                    }}
                  >
                    <option value="">全部成员</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </SelectField>
                </Label>
                <Label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground sm:w-48">
                  {body ? "体脂秤" : "血压计"}
                  <SelectField
                    value={device}
                    onChange={(e) => setDevice(e.target.value)}
                  >
                    <option value="">
                      {body ? "全部体脂秤" : "全部血压计"}
                    </option>
                    {devices
                      .filter((d) =>
                        body
                          ? d.profile === scaleProfile
                          : d.profile !== scaleProfile,
                      )
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {deviceLabel(d)}
                        </option>
                      ))}
                  </SelectField>
                </Label>
              </>
            )}
            {!overview && (
              <Label className="col-span-2 grid min-w-0 gap-1.5 text-xs text-muted-foreground sm:w-auto">
                时间范围
                {datePicker}
              </Label>
            )}
            {!overview && (
              <Label className="col-span-2 flex h-9 items-center gap-2 text-sm text-foreground sm:col-span-1">
                <CheckboxField
                  type="checkbox"
                  checked={unassigned}
                  onChange={(e) => {
                    setUnassigned(e.target.checked);
                    if (e.target.checked) {
                      setMember("");
                      setPeriod("all");
                    }
                  }}
                />
                待归属
              </Label>
            )}
            {range && (
              <Button
                variant="outline"
                size="sm"
                className="h-9"
                onClick={() => {
                  setZoomFrom("");
                  setZoomTo("");
                }}
              >
                <RotateCcw className="size-3.5" />
                恢复完整范围
              </Button>
            )}
          </div>
          {range && !overview && (
            <p className="mt-3 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
              当前视野：{date(range.from)} — {date(range.to)} ·
              测量记录及导出已联动
            </p>
          )}
        </div>
      )}
      {error && (
        <Alert variant="destructive" className="rounded-2xl bg-card">
          <AlertDescription>
            数据暂时无法更新，保留上次成功读取的结果。{error}
          </AlertDescription>
        </Alert>
      )}
      {member && !filteredMembers.length ? (
        <Empty>
          成员未找到。
          <Button variant="link" onClick={() => setMember("")}>
            返回全员
          </Button>
        </Empty>
      ) : !members.length && !unassigned ? (
        <Empty>
          还没有家庭成员。
          <Button variant="link" asChild>
            <Link to="/members">添加家人</Link>
          </Button>
        </Empty>
      ) : familyOverview ? (
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          {metrics.map((metric) =>
            curveResource(metric).loading && !curveResource(metric).loaded ? (
              <Skeleton key={metric} className="h-96 rounded-2xl" />
            ) : (
              <MetricPlot
                key={metric}
                metric={metric}
                rows={plotRows}
                error={curveResource(metric).error}
                member={{ name: "全员" }}
                familyMembers={members}
                overview
                showMemberName={false}
                range={range}
                domain={domain}
              />
            ),
          )}
        </div>
      ) : (
        displayGroups.map((m) => (
          <section key={m.id || "unassigned"} className="space-y-4">
            {(!overview || !member) && (
              <div className="flex items-center gap-2.5">
                <h2 className="text-lg font-semibold tracking-tight">
                  {m.name}
                </h2>
                {!overview && (
                  <Badge
                    variant="secondary"
                    className="rounded-full font-normal text-muted-foreground"
                  >
                    最新设备测量
                  </Badge>
                )}
              </div>
            )}
            <LatestCards
              items={latestRows.filter((row) => row.member_id === m.id)}
              metrics={metrics}
              loading={loadingMetrics}
              unavailable={unavailableMetrics}
            />
            <div className="grid min-w-0 gap-4 xl:grid-cols-2">
              {metrics.map((metric) =>
                curveResource(metric).loading &&
                !curveResource(metric).loaded ? (
                  <Skeleton key={metric} className="h-96 rounded-2xl" />
                ) : (
                  <MetricPlot
                    key={metric}
                    metric={metric}
                    rows={plotRows.filter((row) => row.member_id === m.id)}
                    error={curveResource(metric).error}
                    member={m}
                    overview={overview}
                    showMemberName={!overview || !member}
                    range={range}
                    domain={domain}
                  />
                ),
              )}
            </div>
          </section>
        ))
      )}
      {!overview && (
        <Card className="health-card gap-4 py-5">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 px-4 sm:px-5">
            <div className="space-y-0.5">
              <CardTitle className="text-base">
                {body ? "称重记录" : "测量记录"}
              </CardTitle>
              <CardDescription className="text-xs">
                {table.data.total} 条 · 保留原始测量
                {table.loading && " · 更新中…"}
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" asChild className="rounded-xl">
              <a
                onClick={(e) => {
                  if (isOffline()) {
                    e.preventDefault();
                    void action(
                      () => exportLocalMeasurements(tableQuery.toString()),
                      "已导出本机缓存数据",
                    );
                  }
                }}
                href={"/api/v1/measurements/export.csv?" + tableQuery}
              >
                <ArrowDownToLine className="size-4" />
                导出 CSV
              </a>
            </Button>
          </CardHeader>
          <CardContent className="px-0">
            {!table.data.items.length ? (
              <div className="px-4 sm:px-5">
                <Empty>
                  {table.loading ? "正在读取测量记录…" : "暂无符合条件的记录"}
                </Empty>
              </div>
            ) : (
              <>
                <div className="divide-y divide-border/70 md:hidden">
                  {table.data.items.map((row) => (
                    <div
                      key={row.id}
                      className="flex flex-col gap-2 px-4 py-3.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          {body ? (
                            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                              <span className="text-lg font-bold tracking-tight tabular-nums text-foreground">
                                {number(row.weight_kg, 2)}
                                <span className="ml-1 text-xs font-normal text-muted-foreground">
                                  kg
                                </span>
                              </span>
                              <span className="text-sm font-medium tabular-nums text-teal-700">
                                {bodyFatValue(row) === null
                                  ? "体脂 —"
                                  : `体脂 ${number(row.body_fat_pct)}%`}
                              </span>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                              <span className="text-lg font-bold tracking-tight tabular-nums text-foreground">
                                {row.systolic}/{row.diastolic}
                                <span className="ml-1 text-xs font-normal text-muted-foreground">
                                  mmHg
                                </span>
                              </span>
                              <span className="text-sm font-medium tabular-nums text-orange-600">
                                {row.pulse} 次/分
                              </span>
                            </div>
                          )}
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {date(row.measured_at)}
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 shrink-0 rounded-lg px-2.5 text-xs"
                          onClick={() => setEditing(row)}
                        >
                          详情 / 编辑
                        </Button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge
                          variant={row.member_name ? "secondary" : "outline"}
                          className="rounded-md font-normal"
                        >
                          {row.member_name || "待归属"}
                        </Badge>
                        <span className="truncate text-muted-foreground">
                          {resolveDeviceLabel(row)}
                        </span>
                        {body && row.weight_valid === false && (
                          <Badge
                            variant="outline"
                            className="border-amber-200 bg-amber-50 text-amber-700"
                          >
                            未锁定 · 不计入趋势
                          </Badge>
                        )}
                      </div>
                      {row.notes && (
                        <p className="line-clamp-2 rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
                          {row.notes}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/35 hover:bg-muted/35">
                        <TableHead className="pl-5">测量时间</TableHead>
                        <TableHead>
                          成员 / {body ? "体脂秤" : "血压计"}
                        </TableHead>
                        {body ? (
                          <>
                            <TableHead>体重</TableHead>
                            <TableHead>估算体脂率</TableHead>
                          </>
                        ) : (
                          <>
                            <TableHead>血压</TableHead>
                            <TableHead>脉搏</TableHead>
                          </>
                        )}
                        <TableHead>备注</TableHead>
                        <TableHead className="pr-5 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {table.data.items.map((row) => (
                        <TableRow key={row.id}>
                          <TableCell className="pl-5">
                            <span className="block font-medium">
                              {date(row.measured_at)}
                            </span>
                            <small className="block text-xs text-muted-foreground">
                              收到于 {date(row.received_at)}
                            </small>
                          </TableCell>
                          <TableCell>
                            <span className="font-medium">
                              {row.member_name || "待归属"}
                            </span>
                            <small className="block text-xs text-muted-foreground">
                              {resolveDeviceLabel(row)}
                            </small>
                          </TableCell>
                          {body ? (
                            <>
                              <TableCell className="font-semibold tabular-nums">
                                {number(row.weight_kg, 2)} kg
                                {row.weight_valid === false && (
                                  <small className="block font-normal text-xs text-amber-600">
                                    未锁定 · 不计入趋势
                                  </small>
                                )}
                              </TableCell>
                              <TableCell className="tabular-nums">
                                {bodyFatValue(row) === null
                                  ? "—"
                                  : `${number(row.body_fat_pct)} %`}
                                <small className="block text-xs text-muted-foreground">
                                  {bodyFatStatus(row.body_fat_status)}
                                </small>
                              </TableCell>
                            </>
                          ) : (
                            <>
                              <TableCell className="font-semibold tabular-nums">
                                {row.systolic}/{row.diastolic}{" "}
                                <small className="font-normal text-muted-foreground">
                                  mmHg
                                </small>
                              </TableCell>
                              <TableCell className="tabular-nums">
                                {row.pulse}{" "}
                                <small className="text-muted-foreground">
                                  次/分
                                </small>
                              </TableCell>
                            </>
                          )}
                          <TableCell className="max-w-48 truncate text-muted-foreground">
                            {row.notes || "—"}
                          </TableCell>
                          <TableCell className="pr-5 text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditing(row)}
                            >
                              详情 / 编辑
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
          <Pagination className="justify-end px-4 sm:px-5">
            <PaginationContent>
              <PaginationItem>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  上一页
                </Button>
              </PaginationItem>
              <PaginationItem className="px-3 text-xs text-muted-foreground">
                第 {page} / {Math.max(1, Math.ceil(table.data.total / 50))} 页
              </PaginationItem>
              <PaginationItem>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page * 50 >= table.data.total}
                  onClick={() => setPage(page + 1)}
                >
                  下一页
                </Button>
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </Card>
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>测量详情与归属</DialogTitle>
            <DialogDescription>
              {editing && resolveDeviceLabel(editing)} ·{" "}
              {date(editing?.measured_at)}
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <>
              <div className="rounded-xl border bg-muted/40 px-4 py-3">
                <p className="text-lg font-bold tracking-tight tabular-nums text-foreground">
                  {body
                    ? `${number(editing.weight_kg, 2)} kg · ${bodyFatValue(editing) === null ? "体脂缺测" : `估算体脂 ${number(editing.body_fat_pct)} %`}`
                    : `${editing.systolic}/${editing.diastolic} mmHg · ${editing.pulse} 次/分`}
                </p>
              </div>
              {body && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-xl border border-border/70 bg-background/60 p-3.5 text-xs">
                  <dt className="text-muted-foreground">原始 ADC</dt>
                  <dd className="font-mono">
                    {editing.raw_adcs?.join(" / ") ||
                      (isOffline() ? "原始诊断数据未离线保存" : "未取得")}
                  </dd>
                  <dt className="text-muted-foreground">估算算法</dt>
                  <dd>{editing.algorithm_version || "未计算"}</dd>
                  <dt className="text-muted-foreground">资料快照</dt>
                  <dd>
                    {editing.profile_snapshot?.height_cm || "—"} cm ·{" "}
                    {editing.profile_snapshot?.age_approximate ? "约 " : ""}
                    {editing.profile_snapshot?.age ?? "—"} 岁 · ADC{" "}
                    {Number(editing.adc_index) + 1}
                  </dd>
                </dl>
              )}
              <form
                key={editing.id}
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  const values = Object.fromEntries(
                    new FormData(event.currentTarget),
                  );
                  void action(async () => {
                    await api(
                      "measurements/" + editing.id,
                      "PATCH",
                      measurementCorrection(
                        editing.member_id,
                        String(values.member_id),
                        String(values.notes),
                      ),
                    );
                    setEditing(null);
                  }, "测量归属与备注已保存");
                }}
              >
                <Label className="grid gap-2">
                  所属成员
                  <SelectField
                    name="member_id"
                    defaultValue={editing.member_id || ""}
                  >
                    <option value="">待归属</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </SelectField>
                </Label>
                <Label className="grid gap-2">
                  备注
                  <Textarea
                    name="notes"
                    defaultValue={editing.notes || ""}
                    rows={3}
                    maxLength={4000}
                  />
                </Label>
                <p className="text-xs text-muted-foreground">
                  原始测量值保持留存。调整称重归属会按所选成员资料重新计算体脂。
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setEditing(null)}
                  >
                    取消
                  </Button>
                  <Button disabled={busy} type="submit">
                    保存更正
                  </Button>
                </div>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
