import type { Row } from "./api";
import type { ChartSeries } from "./chartDomain";

export const glucoseTimings = [
  { id: "fasting", name: "空腹", color: "#2563eb" },
  { id: "after_1h", name: "餐一", color: "#ea780c" },
  { id: "after_2h", name: "餐二", color: "#059669" },
  { id: "after_3h", name: "餐三", color: "#7c3aed" },
];
export const meals: Record<string, string> = {
  breakfast: "早餐",
  lunch: "午餐",
  dinner: "晚餐",
};
const unmarked = { id: "unmarked", name: "未标注", color: "#64748b" };

export function glucoseTiming(row: Row) {
  return glucoseTimings.find((t) => t.id === row.glucose_timing) ?? unmarked;
}

// Keep individual readings, including repeats within the same minute.
export function glucoseView(rows: Row[], timing: string) {
  const readings = rows.filter(
    (r) =>
      r.kind === "blood_glucose" && (!timing || r.glucose_timing === timing),
  );
  const series: ChartSeries[] = [];
  for (const slot of [...glucoseTimings, unmarked]) {
    const data = readings
      .filter((r) => glucoseTiming(r) === slot)
      .map((r): [number, number] => [
        Date.parse(r.measured_at),
        Number(r.value),
      ])
      .sort((a, b) => a[0] - b[0]);
    if (data.length) series.push({ ...slot, data });
  }
  return { readings, series };
}

// Latest readings are independent of the date and timing filters on the chart.
export function glucoseReport(
  rows: Row[],
  members: Row[],
  bounds: { from?: string; to?: string },
  timing: string,
) {
  const from = bounds.from ? Date.parse(bounds.from) : -Infinity;
  const to = bounds.to ? Date.parse(bounds.to) : Infinity;
  const groups = members.map((member) => ({
    member,
    latest: undefined as Row | undefined,
    byTiming: new Map<string, Row>(),
    points: [] as Row[],
  }));
  const byMember = new Map(groups.map((group) => [group.member.id, group]));
  const history: Row[] = [];
  // Online and offline observations are both ordered newest first.
  for (const row of rows) {
    const group = byMember.get(row.member_id);
    const stamp = Date.parse(row.measured_at);
    if (!group || row.kind !== "blood_glucose" || !Number.isFinite(stamp))
      continue;
    group.latest ??= row;
    if (row.glucose_timing && !group.byTiming.has(row.glucose_timing)) {
      group.byTiming.set(row.glucose_timing, row);
    }
    if (
      stamp < from ||
      stamp >= to ||
      (timing && row.glucose_timing !== timing)
    )
      continue;
    group.points.push(row);
    history.push(row);
  }
  return { groups, history };
}
