import type { Row } from "./api";
import type { ChartSeries } from "./chartDomain";

export const glucoseTimings = [
  { id: "fasting", name: "空腹", color: "#2563eb" },
  { id: "before_meal", name: "餐前", color: "#db2777" },
  { id: "after_meal", name: "餐后", color: "#0e7490" },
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
