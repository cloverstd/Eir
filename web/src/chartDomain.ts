import { glucoseView } from "./glucoseDomain.ts";
import type { Row } from "./api";
export type TimeRange = { from: number; to: number };
export type ChartSeries = {
  id: string;
  name: string;
  data: [number, number | null][];
  color?: string;
  lineType?: "solid" | "dashed";
  diastolic?: boolean;
  axis?: "right";
};

export function seriesExtrema(data: ChartSeries["data"], { from, to }: TimeRange) {
  let min = Infinity;
  let max = -Infinity;
  for (const [stamp, value] of data) {
    if (stamp >= from && stamp <= to && value !== null && Number.isFinite(value)) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (min === Infinity) return;

  // A flat series still contributes to the chart-wide weight lines.
  const points: { coord: [number, number]; kind: "min" | "max" }[] = [];
  if (min !== max) {
    for (const [stamp, value] of data) {
      if (stamp >= from && stamp <= to && (value === min || value === max)) {
        points.push({ coord: [stamp, value], kind: value === max ? "max" : "min" });
      }
    }
  }
  return { min, max, points };
}

type Band = [number, number];
export type Reference = {
  label: string;
  source: string;
  url: string;
  band: Band;
  diastolicBand?: Band;
  // These ranges exclude the upper bound and show their limits on the axis.
  upperExclusive?: boolean;
};
export type Metric = "blood_pressure" | "pulse" | "weight" | "body_fat" | "waist" | "blood_glucose";

function memberHeight(member: Row) {
  const cm = Number(member.height_cm);
  return cm >= 50 && cm <= 250 ? cm / 100 : undefined;
}

export function ageInShanghai(member: Row, now = new Date()) {
  const birth = (member.birth_date || member.birth_month || "").slice(0, 10);
  if (!birth) return null;
  const [year, month, day = 1] = birth.split("-").map(Number);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (key: string) =>
    Number(parts.find((p) => p.type === key)?.value);
  const age =
    part("year") -
    year -
    Number(
      part("month") < month || (part("month") === month && part("day") < day),
    );
  return Number.isFinite(age) && age >= 0 ? age : null;
}
export function referenceFor(
  metric: Metric,
  member: Row | undefined,
  now = new Date(),
  timing = "",
): Reference | undefined {
  if (!member || metric === "waist") return;
  const age = ageInShanghai(member, now);
  if (age === null || age < 18) return;
  if (metric === "blood_pressure")
    return {
      label: "成人血压参考（不含正常高值）",
      source: "国家卫生健康委员会",
      url: "https://www.nhc.gov.cn/sps/c100088/202301/f01895a06c5349ef999f25da833c166d/files/1732844468193_68545.pdf#page=56",
      band: [90, 120],
      diastolicBand: [60, 80],
      upperExclusive: true,
    };
  if (metric === "blood_glucose") {
    if (timing === "fasting")
      return {
        label: "成人空腹血糖参考",
        source: "国家卫生健康委员会",
        url: "https://www.nhc.gov.cn/sps/c100088/202301/f01895a06c5349ef999f25da833c166d/files/1732844468278_20318.pdf#page=64",
        band: [3.9, 6.1],
        upperExclusive: true,
      };
    if (timing === "after_2h")
      return {
        label: "餐后 2 小时参考 · 3.9 仅为阴影下沿",
        source: "国家医疗保障局",
        url: "https://www.nhsa.gov.cn/art/2024/9/15/art_14_13876.html",
        band: [3.9, 7.8],
        upperExclusive: true,
      };
    return;
  }
  if (metric === "pulse")
    return {
      label: "成人静息参考",
      source: "American Heart Association",
      url: "https://www.heart.org/en/health-topics/high-blood-pressure/the-facts-about-high-blood-pressure/all-about-heart-rate-pulse",
      band: [60, 100],
    };
  if (metric === "weight") {
    const height = memberHeight(member);
    if (!height) return;
    return {
      label: `按当前身高 ${member.height_cm} cm · 18.5 ≤ BMI < 24`,
      source: "国家卫生健康委员会",
      url: "https://www.nhc.gov.cn/wjw/ylyjs/202412/b3d40e0141834897808ce6c9dce76a60/files/1736390749000_59785.pdf#page=2",
      band: [18.5 * height * height, 24 * height * height],
      upperExclusive: true,
    };
  }
  if (age > 80 || !["male", "female"].includes(member.sex)) return;
  const index = age < 40 ? 0 : age < 60 ? 1 : 2;
  const bands: [number, number][] =
    member.sex === "male"
      ? [
          [8, 19.9],
          [11, 21.9],
          [13, 24.9],
        ]
      : [
          [21, 32.9],
          [23, 33.9],
          [24, 35.9],
        ];
  return {
    label: `成人体脂参考 · ${age < 40 ? "18–39" : age < 60 ? "40–59" : "60–80"} 岁 · ${member.sex === "male" ? "男" : "女"}${member.birth_date ? "" : " · 年龄近似"}`,
    source: "Omron BF511 成人分级",
    url: "https://www.omron-healthcare.com/storage/files/manuals/hbf-511_b_t/5322544-0i_web_im-hbf-511-e-en-09-09-2022.pdf",
    band: bands[index],
  };
}

// Health history and offline snapshots also contain unrelated metrics.
export function personalReference(kind: string, member?: Row, timing = "") {
  if (kind === "weight" || kind === "blood_pressure" || kind === "blood_glucose")
    return referenceFor(kind, member, new Date(), timing);
}

export function missingWeightHeight(kind: string, member?: Row) {
  if (kind !== "weight" || !member) return false;
  return !memberHeight(member) && (ageInShanghai(member) ?? 0) >= 18;
}

export function referenceRange(band: Band) {
  return `${+band[0].toFixed(2)}–<${+band[1].toFixed(2)}`;
}

export function referenceDescription(reference: Reference, unit: string) {
  const primary = referenceRange(reference.band);
  if (!reference.diastolicBand) return `${primary} ${unit}`;
  return `收缩压 ${primary}，舒张压 ${referenceRange(reference.diastolicBand)} ${unit}`;
}

// Prefer the band edges to nearby grid ticks. Keep the same scale when a
// legend item is toggled, but recalculate for a new time window or member.
export function referenceAxis(
  reference: Reference,
  series: Pick<ChartSeries, "data" | "axis">[],
  plotHeight: number,
) {
  const edges = [...(reference.diastolicBand ?? []), ...reference.band];
  let min = edges[0];
  let max = edges[edges.length - 1];
  for (const line of series) {
    if (line.axis === "right") continue;
    for (const [, value] of line.data) {
      if (value === null || !Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  const padding = (max - min) * 0.1;
  min = Math.max(0, Math.floor(min - padding));
  max = Math.ceil(max + padding);
  const span = max - min;
  const target = span / 6;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10]
    .map((n) => n * magnitude)
    .find((n) => n >= target)!;
  const ticks = [...edges];
  const gap = (span * 15) / plotHeight;
  for (let i = Math.ceil(min / step); i <= Math.floor(max / step); i++) {
    const value = i * step;
    if (edges.every((edge) => Math.abs(edge - value) >= gap))
      ticks.push(value);
  }
  // An outlier can squeeze adjacent limits together. Stagger their labels
  // horizontally instead of hiding one or shifting its Y position.
  const staggered = new Set<number>();
  for (let i = 1; i < edges.length; i++) {
    if (edges[i] - edges[i - 1] < gap && !staggered.has(edges[i - 1]))
      staggered.add(edges[i]);
  }
  return { min, max, edges, staggered, ticks: ticks.sort((a, b) => a - b) };
}

export function metricSeries(rows: Row[], metric: Metric): ChartSeries[] {
  if (metric === "blood_glucose") return glucoseView(rows, "").series;
  const keys =
    metric === "blood_pressure"
      ? [
          ["systolic", "收缩压"],
          ["diastolic", "舒张压"],
        ]
      : metric === "pulse"
        ? [["pulse", "脉搏"]]
        : metric === "weight"
          ? [["weight_kg", "体重"]]
          : metric === "waist"
            ? [["value", "腰围"]]
            : [["body_fat_pct", "估算体脂率"]];
  const kind =
    metric === "blood_pressure" || metric === "pulse"
      ? "blood_pressure"
      : metric === "waist" ? "waist" : "body_composition";
  const points = rows
    .filter(
      (row) =>
        row.kind === kind &&
        row.measured_at &&
        Number.isFinite(Date.parse(row.measured_at)),
    )
    .sort(
      (a, b) =>
        Date.parse(a.measured_at) - Date.parse(b.measured_at) ||
        String(a.id).localeCompare(String(b.id)),
    );
  const series: ChartSeries[] = keys.map(([key, name]) => ({
    id: key,
    ...(key === "diastolic" && { diastolic: true }),
    name,
    data: points.map((row) => [
      Date.parse(row.measured_at),
      row.weight_valid === false ||
      (metric === "body_fat" && row.body_fat_status !== "estimated") ||
      row[key] == null
        ? null
        : Number(row[key]),
    ]),
  }));
  if (metric === "body_fat") {
    series.push({
      id: "bmi",
      name: "BMI",
      color: "#7c3aed",
      lineType: "dashed",
      axis: "right",
      data: points.map((row) => {
        const bmi = Number(row.bmi);
        return [
          Date.parse(row.measured_at),
          row.weight_valid === false || !Number.isFinite(bmi) || bmi <= 0 ? null : bmi,
        ];
      }),
    });
  }
  return series;
}
// Member colors remain consistent across all household metric charts.
const memberColors = ["#2563eb", "#c2410c", "#059669", "#9333ea", "#be185d", "#0e7490", "#a16207", "#4f46e5"];
export function familyMetricSeries(rows: Row[], metric: Metric, members: Row[]): ChartSeries[] {
  const names = new Map<string, number>();
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.member_id) continue;
    const points = grouped.get(row.member_id) || [];
    points.push(row);
    grouped.set(row.member_id, points);
  }
  return members.flatMap((member, index) => {
    const occurrence = (names.get(member.name) || 0) + 1;
    names.set(member.name, occurrence);
    const duplicate = members.some((other) => other.id !== member.id && other.name === member.name);
    const label = duplicate ? `${member.name}（${occurrence}）` : member.name;
    return metricSeries(grouped.get(member.id) || [], metric).map((series, part) => ({
      ...series,
      id: `${member.id}:${series.id}`,
      name: metric === "blood_pressure" || metric === "blood_glucose" || series.axis === "right" ? `${label} · ${series.name}` : label,
      color: memberColors[index] || `hsl(${Math.round(index * 137.508) % 360}, 65%, 42%)`,
      lineType: part === 1 ? "dashed" as const : "solid" as const,
    }));
  });
}
export function zoomRange(from: string, to: string): TimeRange | undefined {
  const a = Date.parse(from),
    b = Date.parse(to);
  return Number.isFinite(a) && Number.isFinite(b) && b > a
    ? { from: a, to: b }
    : undefined;
}
export function applyZoom(query: string, range?: TimeRange) {
  const q = new URLSearchParams(query);
  if (!range) return q.toString();
  const start = q.has("from")
    ? Math.max(Date.parse(q.get("from")!), range.from)
    : range.from;
  const end = q.has("to")
    ? Math.min(Date.parse(q.get("to")!), range.to + 1)
    : range.to + 1;
  q.set("from", new Date(start).toISOString());
  q.set("to", new Date(Math.max(start + 1, end)).toISOString());
  return q.toString();
}
export async function loadSeries(
  query: string,
  read: (
    path: string,
  ) => Promise<{ items: Row[]; next_cursor?: string | null }>,
) {
  const q = new URLSearchParams(query);
  q.delete("page");
  q.delete("page_size");
  q.delete("group");
  const rows = new Map<string, Row>(),
    cursors = new Set<string>();
  while (true) {
    const result = await read("measurements/series?" + q);
    for (const row of result.items) rows.set(row.id, row);
    if (!result.next_cursor) return [...rows.values()];
    if (cursors.has(result.next_cursor))
      throw new Error("历史数据分页异常，请稍后重试");
    cursors.add(result.next_cursor);
    q.set("cursor", result.next_cursor);
  }
}
