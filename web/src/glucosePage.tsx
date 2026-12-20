import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Droplet, SlidersHorizontal } from "lucide-react";
import { api, date, isOffline } from "./api";
import type { Row } from "./api";
import { useQueryState } from "./routing";
import { useResource } from "./realtime";
import { rangeBounds } from "./dateDomain";
import { healthQuery, loadObservationSeries } from "./healthDomain";
import {
  glucoseReport,
  glucoseTiming,
  glucoseTimings,
  glucoseView,
  meals,
} from "./glucoseDomain";
import { GlucoseFilter, GlucoseReading } from "./glucose";
import { ManualRecordDialog } from "./manualRecord";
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
  members: Row[];
  revision: number;
  busy: boolean;
  action: (fn: () => Promise<unknown>, message?: string) => Promise<void>;
};

function MemberGlucose({
  group,
}: {
  group: ReturnType<typeof glucoseReport>["groups"][number];
}) {
  const { member, latest, byTiming, points } = group;
  const series = useMemo(() => glucoseView(points, "").series, [points]);
  return (
    <section className="space-y-3" aria-label={`${member.name}的血糖`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="break-words text-lg font-semibold">{member.name}</h2>
        {latest && (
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
        <p className="text-sm text-muted-foreground">暂无血糖记录</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {glucoseTimings.map((slot) => {
              const row = byTiming.get(slot.id);
              return (
                <Card
                  key={slot.id}
                  className="health-card gap-1 px-3.5 py-3.5 sm:px-5"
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
                    <span className="text-xs text-muted-foreground">
                      mmol/L
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {row ? date(row.measured_at) : "暂无测量"}
                  </p>
                </Card>
              );
            })}
          </div>
          <Card className="health-card gap-3 py-4">
            <CardHeader className="flex items-center gap-2 px-4">
              <Droplet className="size-4 text-cyan-600" />
              <CardTitle className="text-sm">血糖趋势</CardTitle>
              <span className="ml-auto text-xs text-muted-foreground">
                {points.length} 个测量点
              </span>
            </CardHeader>
            <CardContent className="min-w-0 px-3">
              {points.length ? (
                <TimeSeriesChart
                  series={series}
                  label={`${member.name}的血糖趋势`}
                  unit="mmol/L"
                  individualReadings
                />
              ) : (
                <Empty>当前筛选范围内暂无血糖记录</Empty>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </section>
  );
}

export function GlucosePage({ members, revision, busy, action }: Props) {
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
  const query = healthQuery(member, "blood_glucose", 1);
  const resource = useResource<Row[]>(
    selected.length ? "glucose:" + query : null,
    (signal) =>
      loadObservationSeries(query, (path) =>
        api(path, "GET", undefined, signal),
      ),
    [],
    revision,
  );
  const { groups, history } = useMemo(
    () =>
      glucoseReport(
        resource.data,
        selected,
        rangeBounds(period, from, to),
        timing,
      ),
    [resource.data, selected, period, from, to, timing],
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
          kind="blood_glucose"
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
            <Droplet className="size-4" />
            记录血糖
          </Button>
        </div>
        <div className="grid min-w-0 grid-cols-2 items-end gap-3 lg:grid-cols-[11rem_14rem_1fr]">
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
          <div className="col-span-2 lg:col-span-1">
            <GlucoseFilter timing={timing} onChange={setTiming} />
          </div>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          时间和时段仅筛选趋势与历史。下方卡片显示各时段的最新读数。
        </p>
      </div>
      {resource.error && (
        <Alert variant="destructive">
          <AlertDescription>
            血糖数据暂时无法更新。{resource.error}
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
            <MemberGlucose key={group.member.id} group={group} />
          ))}
          <Card className="health-card gap-3 px-4 py-5 sm:px-5">
            <div className="flex items-center justify-between">
              <CardTitle>血糖历史记录</CardTitle>
              <span className="text-xs text-muted-foreground">
                共 {history.length} 条
              </span>
            </div>
            {history.length ? (
              <div className="divide-y">
                {history
                  .slice((visiblePage - 1) * 50, visiblePage * 50)
                  .map((row) => (
                    <GlucoseReading
                      key={row.id}
                      row={row}
                      time={date(row.measured_at)}
                      memberName={
                        member
                          ? undefined
                          : selected.find((m) => m.id === row.member_id)?.name
                      }
                    >
                      {!offline && row.source === "manual" && (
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
                            description={`确认删除 ${date(row.measured_at)} 的血糖记录？`}
                            busy={busy}
                            action={action}
                            message="血糖记录已删除"
                            run={() =>
                              api(
                                `members/${row.member_id}/observations/${row.source_record_id}`,
                                "DELETE",
                              )
                            }
                          />
                        </div>
                      )}
                    </GlucoseReading>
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
