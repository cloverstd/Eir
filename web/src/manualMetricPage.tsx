import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Droplet, Ruler, SlidersHorizontal } from "lucide-react";
import { api, date, isOffline } from "./api";
import type { Row } from "./api";
import { useQueryState } from "./routing";
import { useResource } from "./realtime";
import { rangeBounds } from "./dateDomain";
import {
  canEditObservation,
  observationPath,
  healthQuery,
  loadObservationSeries,
  manualMetricReport,
  metricNames,
} from "./healthDomain";
import type { ManualMetric } from "./healthDomain";
import { metricSeries, personalReference } from "./chartDomain";
import { metricTheme } from "./lib/metricTheme";
import { glucoseTiming, glucoseTimings, meals } from "./glucoseDomain";
import { GlucoseFilter } from "./glucose";
import { ManualReading, ManualRecordDialog } from "./manualRecord";
import { ConfirmAction } from "./lifecycle";
import { DateRangePicker } from "./components/DatePicker";
import { TimeSeriesChart } from "./components/TimeSeriesChart";
import { Empty, Pages, SelectField } from "./components/forms";
import { Alert, AlertDescription } from "./components/ui/alert";
import { Button } from "./components/ui/button";
import { Card, CardHeader, CardContent, CardTitle } from "./components/ui/card";
import { Label } from "./components/ui/label";
import { Skeleton } from "./components/ui/skeleton";

type Props = {
  kind: ManualMetric;
  members: Row[];
  revision: number;
  busy: boolean;
  action: (fn: () => Promise<unknown>, message?: string) => Promise<void>;
};

function GlucoseCards({ byTiming }: { byTiming: Map<string, Row> }) {
  return (
    <div className="grid grid-cols-6 gap-2 sm:grid-cols-5 sm:gap-3">
      {glucoseTimings.map((slot) => {
        const row = byTiming.get(slot.id);
        return (
          <Card
            key={slot.id}
            className="health-card col-span-2 gap-1 px-2 py-3.5 max-sm:nth-[-n+2]:col-span-3 sm:col-span-1 sm:px-3"
          >
            <div className="flex items-center gap-1.5 text-sm font-medium">
              <span
                className="size-2 rounded-full"
                style={{ background: slot.color }}
              />
              {slot.name}
              {row?.meal && (
                <span className="text-xs text-muted-foreground">
                  · {meals[row.meal]}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5">
              <strong className="text-2xl tabular-nums">
                {row?.value ?? "—"}
              </strong>
              <span className="text-xs text-muted-foreground">mmol/L</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {row ? date(row.measured_at) : "暂无测量"}
            </p>
          </Card>
        );
      })}
    </div>
  );
}

function MemberMetric({
  kind,
  group,
  timing,
}: {
  kind: ManualMetric;
  group: ReturnType<typeof manualMetricReport>["groups"][number];
  timing: string;
}) {
  const { member, latest, byTiming, points } = group;
  const series = useMemo(() => metricSeries(points, kind), [points, kind]);
  const glucose = kind === "blood_glucose";
  const name = metricNames[kind];
  const Icon = glucose ? Droplet : Ruler;
  const theme = metricTheme[kind];
  return (
    <section className="space-y-3" aria-label={`${member.name}的${name}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="break-words text-lg font-semibold">{member.name}</h2>
        {glucose && latest && (
          <span className="text-xs text-muted-foreground">
            最新血糖 · {glucoseTiming(latest).name}
            {latest.meal && ` · ${meals[latest.meal]}`} ·{" "}
            <strong className="text-foreground">{latest.value} mmol/L</strong>
            {" · "}
            {date(latest.measured_at)}
          </span>
        )}
      </div>
      {!latest ? (
        <p className="text-sm text-muted-foreground">暂无{name}记录</p>
      ) : (
        <>
          {glucose ? (
            <GlucoseCards byTiming={byTiming} />
          ) : (
            <Card className="health-card flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-4">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                  <Ruler className="size-5" />
                </span>
                <div>
                  <div className="text-xs font-medium text-muted-foreground">
                    最新腰围
                  </div>
                  <time
                    className="text-xs tabular-nums text-muted-foreground"
                    dateTime={latest.measured_at}
                  >
                    {date(latest.measured_at)}
                  </time>
                </div>
              </div>
              <span className="text-sm text-muted-foreground">
                <strong className="text-2xl tabular-nums text-foreground">
                  {latest.value}
                </strong>{" "}
                cm
              </span>
            </Card>
          )}
          <Card className="health-card gap-3 py-4">
            <CardHeader className="flex items-center gap-2 px-4">
              <Icon className={`size-4 ${theme.iconText}`} />
              <CardTitle className="text-sm">{name}趋势</CardTitle>
              <span className="ml-auto text-xs text-muted-foreground">
                {points.length} 个测量点
              </span>
            </CardHeader>
            <CardContent className="min-w-0 px-3">
              {points.length ? (
                <TimeSeriesChart
                  series={series}
                  reference={personalReference(kind, member, timing)}
                  label={`${member.name}的${name}趋势`}
                  unit={glucose ? "mmol/L" : "cm"}
                  accentColor={theme.chartColor}
                  individualReadings
                />
              ) : (
                <Empty>当前筛选范围内暂无{name}记录</Empty>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </section>
  );
}

export function ManualMetricPage({
  kind,
  members,
  revision,
  busy,
  action,
}: Props) {
  const glucose = kind === "blood_glucose";
  const name = metricNames[kind];
  const Icon = glucose ? Droplet : Ruler;
  const [member, setMember] = useQueryState("member_id", "", ["page"]);
  const [timing, setTiming] = useQueryState("glucose_timing", "", ["page"]);
  const [page, setPage] = useQueryState("page", 1);
  const [from, setFrom] = useQueryState("from", "", ["page"]);
  const [to, setTo] = useQueryState("to", "", ["page"]);
  const [period, setPeriod] = useQueryState(
    "period",
    from || to ? "custom" : "all",
    ["page"],
  );
  const [dialog, setDialog] = useState<"new" | Row | null>(null);
  const selected = useMemo(
    () => members.filter((m) => !member || m.id === member),
    [members, member],
  );
  const query = healthQuery(member, kind, 1);
  const resource = useResource<Row[]>(
    selected.length ? "observations:" + query : null,
    (signal) =>
      loadObservationSeries(query, (path) =>
        api(path, "GET", undefined, signal),
      ),
    [],
    revision,
  );
  const { groups, history } = useMemo(
    () =>
      manualMetricReport(
        kind,
        resource.data,
        selected,
        rangeBounds(period, from, to),
        timing,
      ),
    [kind, resource.data, selected, period, from, to, timing],
  );
  const visiblePage = Math.min(
    page,
    Math.max(1, Math.ceil(history.length / 50)),
  );
  const offline = isOffline();

  return (
    <div className="space-y-5">
      {dialog && (
        <ManualRecordDialog
          kind={kind}
          member={member}
          members={members}
          record={dialog === "new" ? undefined : dialog}
          busy={busy}
          action={action}
          onClose={() => setDialog(null)}
        />
      )}
      <div className="health-card space-y-3 border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <SlidersHorizontal className="size-3.5" /> 筛选条件
          </span>
          <Button
            size="sm"
            className="h-9 rounded-xl"
            disabled={busy || !members.length || offline}
            onClick={() => setDialog("new")}
          >
            <Icon className="size-4" />
            记录{name}
          </Button>
        </div>
        <div
          className={`grid min-w-0 grid-cols-2 items-end gap-3 ${glucose ? "lg:grid-cols-[11rem_14rem_1fr]" : "sm:grid-cols-[11rem_minmax(14rem,22rem)]"}`}
        >
          <Label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
            家庭成员
            <SelectField
              value={member}
              onChange={(e) => setMember(e.target.value)}
            >
              <option value="">全部成员</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </SelectField>
          </Label>
          <Label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
            时间范围
            <DateRangePicker
              className="min-w-0 sm:min-w-0"
              period={period}
              from={from}
              to={to}
              onChange={(value) => {
                setPeriod(value.period);
                setFrom(value.from);
                setTo(value.to);
              }}
            />
          </Label>
          {glucose && (
            <div className="col-span-2 lg:col-span-1">
              <GlucoseFilter timing={timing} onChange={setTiming} />
            </div>
          )}
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {glucose
            ? "时间和时段仅筛选趋势与历史。下方卡片显示各时段的最新读数。"
            : "时间范围仅影响趋势和历史，最新腰围不受影响。"}
        </p>
      </div>
      {resource.error && (
        <Alert variant="destructive">
          <AlertDescription>
            {name}数据暂时无法更新。{resource.error}
          </AlertDescription>
        </Alert>
      )}
      {!selected.length ? (
        <Empty>
          {member ? (
            <>
              成员未找到。
              <Button variant="link" onClick={() => setMember("")}>
                返回全员
              </Button>
            </>
          ) : (
            <>
              还没有家庭成员。
              <Button variant="link" asChild>
                <Link to="/members">添加家人</Link>
              </Button>
            </>
          )}
        </Empty>
      ) : !resource.loaded ? (
        resource.loading && <Skeleton className="h-80 rounded-2xl" />
      ) : (
        <>
          {groups.map((group) => (
            <MemberMetric
              kind={kind}
              key={group.member.id}
              group={group}
              timing={timing}
            />
          ))}
          <Card className="health-card gap-3 px-4 py-5 sm:px-5">
            <div className="flex items-center justify-between">
              <CardTitle>{name}历史记录</CardTitle>
              <span className="text-xs text-muted-foreground">
                共 {history.length} 条
              </span>
            </div>
            {history.length ? (
              <div className="divide-y">
                {history
                  .slice((visiblePage - 1) * 50, visiblePage * 50)
                  .map((row) => (
                    <ManualReading
                      key={row.id}
                      row={row}
                      time={date(row.measured_at)}
                      memberName={
                        member
                          ? undefined
                          : selected.find((m) => m.id === row.member_id)?.name
                      }
                    >
                      {!offline && canEditObservation(row) && (
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="link"
                            disabled={busy}
                            onClick={() => setDialog(row)}
                          >
                            编辑
                          </Button>
                          <ConfirmAction
                            label="删除"
                            description={`确认删除 ${date(row.measured_at)} 的${name}记录？${row.source === "device" ? "再次同步不会恢复这条记录。" : ""}`}
                            busy={busy}
                            action={action}
                            message={`${name}记录已删除`}
                            run={() =>
                              api(
                                observationPath(row.member_id, row),
                                "DELETE",
                              )
                            }
                          />
                        </div>
                      )}
                    </ManualReading>
                  ))}
              </div>
            ) : (
              <Empty>暂无符合条件的记录</Empty>
            )}
            {history.length > 50 && (
              <Pages
                page={visiblePage}
                total={history.length}
                setPage={setPage}
              />
            )}
          </Card>
        </>
      )}
    </div>
  );
}
