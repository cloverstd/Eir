import test from "node:test";
import assert from "node:assert/strict";
import {
  healthQuery,
  loadObservationSeries,
  manualMetricReport,
} from "../src/healthDomain.ts";
import { metricSeries } from "../src/chartDomain.ts";
import { rangeBounds } from "../src/dateDomain.ts";
import { localRead } from "../src/offlineData.ts";
import { routeForPath } from "../src/routingDomain.ts";

const people = [{ id: "a" }, { id: "b" }, { id: "empty" }];
const waist = (id, member_id, measured_at, value) => ({
  id,
  member_id,
  kind: "waist",
  unit: "cm",
  measured_at,
  value,
});

test("waist latest stays independent of Shanghai date filters and member history", () => {
  assert.equal(routeForPath("/waist").page, "waist");
  const rows = [
    { ...waist("0", "a", "2026-12-05T00:00:00Z", 6.1), kind: "blood_glucose" },
    waist("1", "a", "2026-12-04T16:00:00Z", 81.25),
    waist("2", "b", "2026-12-04T04:30:00Z", 74.5),
    waist("3", "a", "2026-12-04T01:15:00Z", 80.2),
    waist("4", "a", "2026-12-03T16:00:00Z", 80.3),
    waist("5", null, "2026-12-03T16:00:00Z", 91),
    waist("6", "missing", "2026-12-03T16:00:00Z", 92),
  ];
  const bounds = rangeBounds("custom", "2026-12-04", "2026-12-04");
  const { groups, history } = manualMetricReport(
    "waist",
    rows,
    people,
    bounds,
    "fasting",
  );
  assert.deepEqual(
    history.map((r) => r.id),
    ["2", "3", "4"],
  );
  assert.equal(groups[0].latest.value, 81.25);
  assert.equal(groups[1].latest.value, 74.5);
  assert.equal(groups[2].latest, undefined);
  assert.deepEqual(
    metricSeries(groups[0].points, "waist")[0].data.map((p) => p[1]),
    [80.3, 80.2],
  );
  const onlyA = manualMetricReport("waist", rows, [people[0]], bounds);
  assert.deepEqual(onlyA.history, groups[0].points);
});

test("offline waist report reads every page and excludes other members and expired rows", async () => {
  const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const observations = Array.from({ length: 205 }, (_, i) =>
    waist(String(i), "a", at(i + 1), 82 + i / 100),
  );
  observations.push(
    waist("other", "b", at(0), 75),
    waist("expired", "a", at(91 * 1440), 83),
  );
  const rows = await loadObservationSeries(
    healthQuery("a", "waist", 5),
    async (path) => localRead(path, { observations }),
  );
  const { groups, history } = manualMetricReport(
    "waist",
    rows,
    [people[0]],
    {},
  );
  assert.equal(groups[0].latest.value, 82);
  assert.equal(groups[0].points.length, 205);
  assert.equal(history.at(-1).id, "204");
});
