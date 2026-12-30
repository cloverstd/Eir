import test from "node:test";
import assert from "node:assert/strict";
import { glucoseView, glucoseTiming } from "../src/glucoseDomain.ts";
import {
  canEditObservation,
  observationPath,
  healthQuery,
  loadObservationSeries,
  manualMetricReport,
} from "../src/healthDomain.ts";
import { localRead } from "../src/offlineData.ts";
import {
  familyMetricSeries,
  metricSeries,
  referenceFor,
} from "../src/chartDomain.ts";
import { normalizeSearch, routeForPath } from "../src/routingDomain.ts";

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
    { ...reading(9, "before_meal", 5.7), meal: "lunch" },
    { ...reading(10, "after_meal", 7.3), source: "device" },
  ];
  const all = glucoseView(rows, "");
  assert.deepEqual(
    all.series.map((s) => s.name),
    ["空腹", "餐前", "餐后", "餐一", "餐二", "餐三", "未标注"],
  );
  assert.equal(new Set(all.series.map((s) => s.color)).size, 7);
  assert.equal(glucoseTiming(rows[6]).name, "未标注");
  const before = glucoseView(rows, "before_meal");
  assert.deepEqual(before.readings, [rows[8]]);
  assert.deepEqual(before.series, [all.series[1]]);
  assert.equal(normalizeSearch("glucose_timing=before_meal"), "glucose_timing=before_meal");
  assert.deepEqual(glucoseView(rows, "after_meal").readings, [rows[9]]);
  const filtered = glucoseView(rows, "after_2h");
  assert.deepEqual(
    filtered.readings.map((r) => r.id),
    ["2", "3", "4"],
  );
  assert.deepEqual(filtered.series, [all.series[4]]);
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

test("glucose page keeps each latest value across date and timing filters", () => {
  assert.equal(routeForPath("/glucose").page, "glucose");
  const rows = [
    reading(1, "after_3h", 6),
    { ...reading(2, "after_2h", 8.8), member_id: "b" },
    { ...reading(3, "after_2h", 7.1), meal: "breakfast" },
    reading(4, "after_2h", 7.3),
    reading(5, "fasting", 5.3),
    reading(6, "after_2h", 6.9),
    reading(7, null, 6.3),
    { ...reading(8, "after_2h", 7), member_id: "deleted" },
  ];
  const selected = [{ id: "a", name: "甲" }];
  const bounds = { from: rows[4].measured_at, to: rows[2].measured_at };
  const { groups, history } = manualMetricReport(
    "blood_glucose",
    rows,
    selected,
    bounds,
    "after_2h",
  );
  assert.deepEqual(
    history.map((r) => r.id),
    ["4"],
  );
  assert.deepEqual(groups[0].points, history);
  assert.equal(groups[0].latest.value, 6);
  assert.equal(groups[0].byTiming.get("after_2h").value, 7.1);
  assert.equal(groups[0].byTiming.get("after_2h").meal, "breakfast");
  assert.equal(groups[0].byTiming.get("fasting").value, 5.3);
  assert(!groups[0].byTiming.has("after_1h"));
  const family = manualMetricReport(
    "blood_glucose",
    rows,
    selected.concat({ id: "b" }, { id: "c" }),
    {},
    "",
  );
  assert.equal(family.history.length, 7);
  assert.equal(family.groups[1].latest.value, 8.8);
  assert.equal(family.groups[2].latest, undefined);
  assert.equal(family.groups[0].points.at(-1).glucose_timing, null);
});

test("overview glucose series never connect different members or timings", () => {
  const rows = [
    reading(1, "after_1h", 7.2),
    reading(2, "fasting", 5.1),
    { ...reading(3, "fasting", 5.8), member_id: "b" },
    { ...reading(4, "fasting", 6.1), member_id: null },
    { ...reading(5, null, 82), kind: "waist" },
  ];
  const members = [
    { id: "a", name: "甲" },
    { id: "b", name: "乙" },
  ];
  const series = familyMetricSeries(rows, "blood_glucose", members);
  assert.deepEqual(
    series.map((s) => s.name),
    ["甲 · 空腹", "甲 · 餐一", "乙 · 空腹"],
  );
  assert.deepEqual(
    series.map((s) => s.data[0][1]),
    [5.1, 7.2, 5.8],
  );
  assert.equal(series[0].color, series[1].color);
  assert.notEqual(series[0].color, series[2].color);
  assert.equal(metricSeries(rows.slice(0, 2), "blood_glucose").length, 2);
  assert.equal(
    referenceFor("blood_glucose", { birth_date: "1998-01-01", sex: "male" }),
    undefined,
  );
});

test("meter glucose edits target the source UUID and leave other device readings read-only", () => {
  const meter = {
    ...reading(1, null, 5.6),
    id: "1:blood_glucose",
    source_record_id: "1",
    source: "device",
  };
  assert.equal(canEditObservation(meter), true);
  assert.equal(observationPath("a", meter), "members/a/device-glucose/1");
  assert.equal(canEditObservation({ ...meter, kind: "weight" }), false);
  assert.equal(canEditObservation({ ...meter, kind: "blood_pressure" }), false);
  const manual = { ...meter, source: "manual", id: "1" };
  assert.equal(canEditObservation(manual), true);
  assert.equal(canEditObservation({ ...manual, estimated: true }), false);
  assert.equal(observationPath("a", manual), "members/a/observations/1");
  assert.equal(observationPath("a"), "members/a/observations");
});
