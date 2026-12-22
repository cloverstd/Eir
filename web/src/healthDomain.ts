import { rangeBounds } from "./dateDomain.ts";
import type { Row } from "./api";

// Overview curves need every original observation, independently of table paging.
export async function loadObservationSeries(
  query: string,
  read: (path: string) => Promise<{ items: Row[]; total: number }>,
) {
  const q = new URLSearchParams(query);
  q.delete("group");
  q.set("page_size", "200");
  const rows = new Map<string, Row>();
  for (let page = 1; page <= 100000; page++) {
    q.set("page", String(page));
    const result = await read("health/observations?" + q);
    if (!Number.isSafeInteger(result.total) || result.total < 0)
      throw new Error("历史数据分页异常，请稍后重试");
    const previousSize = rows.size;
    for (const row of result.items) rows.set(row.id, row);
    if (page * 200 >= result.total) return [...rows.values()];
    if (rows.size === previousSize)
      throw new Error("历史数据分页异常，请稍后重试");
  }
  throw new Error("历史数据过多，请缩小时间范围");
}

export const metricNames: Record<string, string> = {
  height: "身高",
  weight: "体重",
  body_fat: "体脂率",
  waist: "腰围",
  blood_pressure: "血压",
  heart_rate: "心率",
  blood_glucose: "血糖",
  oxygen_saturation: "血氧",
  temperature: "体温",
  bmi: "BMI",
};
export const historyNames: Record<string, string> = {
  condition: "既往疾病",
  surgery: "手术史",
  allergy: "过敏及反应",
  medication: "用药",
  family: "家族史",
};
export const documentNames: Record<string, string> = {
  report: "体检报告",
  lab: "化验单",
  prescription: "处方",
  imaging: "影像资料",
  other: "其他",
};
export function healthQuery(
  member: string,
  kind: string,
  page: number,
  from = "",
  to = "",
  group = "day",
  source = "",
  period = from || to ? "custom" : "all",
  now = Date.now(),
) {
  const q = new URLSearchParams({
    member_id: member,
    page: String(page),
    page_size: "50",
    group,
  });
  if (kind) q.set("kind", kind);
  if (source) q.set("source", source);
  const bounds = rangeBounds(period, from, to, now);
  if (bounds.from) q.set("from", bounds.from);
  if (bounds.to) q.set("to", bounds.to);
  return q.toString();
}
export function memberAge(
  member: Record<string, any>,
  now = new Date(),
): string {
  const birth = member.birth_date?.slice(0, 10) || member.birth_month;
  if (!birth) return "未填写出生信息";
  const parts = birth.split("-").map(Number),
    local = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
  const get = (name: string) =>
    Number(local.find((p) => p.type === name)?.value);
  let age = get("year") - parts[0];
  if (
    get("month") < parts[1] ||
    (parts[2] && get("month") === parts[1] && get("day") < parts[2])
  )
    age--;
  return `${member.birth_date ? "" : "约 "}${age} 岁`;
}

export function canEditObservation(row: Row) {
  return (
    !row.estimated &&
    (row.source === "manual" ||
      (row.source === "device" && row.kind === "blood_glucose"))
  );
}

export function observationPath(member: string, row?: Row | null) {
  const resource = row?.source === "device" ? "device-glucose" : "observations";
  return `members/${member}/${resource}${row ? `/${row.source_record_id}` : ""}`;
}

export type ManualMetric = "waist" | "blood_glucose";

// Latest readings are independent of the date and timing filters on the chart.
export function manualMetricReport(
  kind: ManualMetric,
  rows: Row[],
  members: Row[],
  bounds: { from?: string; to?: string },
  timing = "",
) {
  const glucose = kind === "blood_glucose";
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
    if (!group || row.kind !== kind || !Number.isFinite(stamp)) continue;
    group.latest ??= row;
    if (
      glucose &&
      row.glucose_timing &&
      !group.byTiming.has(row.glucose_timing)
    ) {
      group.byTiming.set(row.glucose_timing, row);
    }
    if (
      stamp < from ||
      stamp >= to ||
      (glucose && timing && row.glucose_timing !== timing)
    )
      continue;
    group.points.push(row);
    history.push(row);
  }
  return { groups, history };
}
