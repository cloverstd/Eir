import test from "node:test";
import assert from "node:assert/strict";
import { glucoseView, glucoseTiming } from "../src/glucoseDomain.ts";
import { healthQuery, loadObservationSeries } from "../src/healthDomain.ts";
import { localRead } from "../src/offlineData.ts";
import { normalizeSearch } from "../src/routingDomain.ts";

const now = Date.now() - 3600000;
const reading = (id, glucose_timing, value, minute = id) => ({
  id: String(id),
  member_id: "a",
  kind: "blood_glucose",
  source: "manual",
  measured_at: new Date(now - minute * 60000).toISOString(),
  value,
  glucose_timing,
});

test("glucose chart preserves raw points and colors when selecting a time slot", () => {
  const rows = [
    reading(1, "after_3h", 5.6),
    reading(2, "after_2h", 7.2),
    { ...reading(3, "after_2h", 7.8, 2), meal: "breakfast" },
    reading(4, "after_2h", 6.5),
    reading(5, "after_1h", 8),
    reading(6, "fasting", 5.2),
    reading(7, undefined, 5.3),
    { ...reading(8, null, 65), kind: "weight" },
  ];
  const all = glucoseView(rows, "");
  assert.deepEqual(
    all.series.map((s) => s.name),
    ["空腹", "餐一", "餐二", "餐三", "未标注"],
  );
  assert.equal(new Set(all.series.map((s) => s.color)).size, 5);
  assert.equal(glucoseTiming(rows[6]).name, "未标注");
  const filtered = glucoseView(rows, "after_2h");
  assert.deepEqual(
    filtered.readings.map((r) => r.id),
    ["2", "3", "4"],
  );
  assert.deepEqual(filtered.series, [all.series[2]]);
  assert.deepEqual(
    filtered.series[0].data.map((p) => p[1]),
    [6.5, 7.2, 7.8],
  );
  assert.deepEqual(glucoseView([], "fasting"), { readings: [], series: [] });
  assert.equal(normalizeSearch("glucose_timing=bad"), "");
  assert.equal(
    normalizeSearch("glucose_timing=fasting"),
    "glucose_timing=fasting",
  );
});

test("offline glucose trend includes every page, with meal labels and member isolation", async () => {
  const observations = Array.from({ length: 205 }, (_, i) => ({
    ...reading(i, "after_1h", 6.5),
    meal: "lunch",
  }));
  observations.push({ ...reading(206, "after_1h", 7), member_id: "b" });
  observations.push(reading(207, "after_1h", 7, 91 * 1440));
  const rows = await loadObservationSeries(
    healthQuery("a", "blood_glucose", 3),
    async (path) => localRead(path, { observations }),
  );
  const { series, readings } = glucoseView(rows, "after_1h");
  assert.equal(series[0].data.length, 205);
  assert.equal(readings.at(-1).meal, "lunch");
  assert.equal(readings.at(-1).id, "204");
});
