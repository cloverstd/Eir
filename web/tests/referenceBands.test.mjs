import test from "node:test";
import assert from "node:assert/strict";
import {
  metricSeries,
  missingWeightHeight,
  personalReference,
  referenceAxis,
  referenceDescription,
  referenceFor,
} from "../src/chartDomain.ts";

const adult = { birth_date: "1990-01-01", height_cm: 160 };
const at = new Date("2026-12-24T04:00:00Z");
const plotHeight = 188;

test("pressure has separate adult systolic and diastolic bands", () => {
  const ref = referenceFor("blood_pressure", adult, at);
  assert.deepEqual(ref.band, [90, 120]);
  assert.deepEqual(ref.diastolicBand, [60, 80]);
  assert.equal(ref.upperExclusive, true);
  assert.equal(referenceDescription(ref, "mmHg"), "收缩压 90–<120，舒张压 60–<80 mmHg");
  const series = metricSeries([{
    kind: "blood_pressure", measured_at: at.toISOString(), systolic: 128, diastolic: 76,
  }], "blood_pressure");
  assert.equal(series.find((s) => s.diastolic).id, "diastolic");
  const axis = referenceAxis(ref, series, plotHeight);
  assert.ok(axis.min < 60 && axis.max > 128);
  for (const edge of [60, 80, 90, 120]) assert.ok(axis.ticks.includes(edge));
});

test("glucose requires an explicit supported timing even for a single series", () => {
  const ref = (timing) => personalReference("blood_glucose", adult, timing);
  for (const timing of ["", "before_meal", "after_meal", "after_1h", "after_3h", "unmarked", "other"])
    assert.equal(ref(timing), undefined);
  assert.deepEqual(ref("fasting").band, [3.9, 6.1]);
  assert.deepEqual(ref("after_2h").band, [3.9, 7.8]);
  assert.match(ref("after_2h").label, /仅为阴影下沿/);
  for (const timing of ["fasting", "after_2h"]) {
    const axis = referenceAxis(ref(timing), [{ data: [[1, 6.5]] }], plotHeight);
    assert.ok(axis.min < 3.9 && axis.max > Math.max(6.5, ref(timing).band[1]));
    assert.ok(ref(timing).band.every((v) => axis.ticks.includes(v)));
  }
});

test("weight uses current height and only missing adult height prompts for data", () => {
  for (const [height_cm, expected] of [[160, "47.36–<61.44 kg"], [180, "59.94–<77.76 kg"]]) {
    const ref = personalReference("weight", { ...adult, height_cm });
    assert.equal(referenceDescription(ref, "kg"), expected);
    assert.equal(ref.upperExclusive, true);
  }
  for (const height_cm of [null, 0, -1, "NaN", Infinity, 251]) {
    const person = { ...adult, height_cm };
    assert.equal(personalReference("weight", person), undefined);
    assert.equal(missingWeightHeight("weight", person), true);
    assert.ok(personalReference("blood_pressure", person));
  }
});

test("no shared, unknown-age or underage adult references, including filtered glucose", () => {
  for (const person of [undefined, {}, { birth_date: "2012-01-01", height_cm: 160 }]) {
    for (const kind of ["blood_pressure", "weight", "blood_glucose"])
      assert.equal(referenceFor(kind, person, at, "fasting"), undefined);
    assert.equal(missingWeightHeight("weight", person), false);
  }
  assert.equal(personalReference("temperature", adult), undefined);
  const birthday = { birth_date: "2008-12-24" };
  assert.equal(referenceFor("blood_pressure", birthday, new Date("2026-12-23T15:59Z")), undefined);
  assert.ok(referenceFor("blood_pressure", birthday, new Date("2026-12-23T16:00Z")));
});

test("outliers keep every limit on the axis and stagger crowded labels on mobile", () => {
  const ref = referenceFor("blood_pressure", adult, at);
  const axis = referenceAxis(ref, [
    { data: [[1, null], [2, 39], [3, 235], [4, NaN]] },
    { axis: "right", data: [[1, 900]] },
  ], plotHeight);
  assert.ok(axis.min < 39 && axis.max > 235 && axis.max < 900);
  assert.ok(axis.staggered.has(90));
  assert.deepEqual(axis.edges, [60, 80, 90, 120]);
  assert.ok(axis.edges.every((edge) => axis.ticks.includes(edge)));
  for (const tick of axis.ticks.filter((v) => !axis.edges.includes(v)))
    assert.ok(axis.edges.every((v) => Math.abs(v - tick) * plotHeight / (axis.max - axis.min) >= 15));
  const narrow = referenceAxis(ref, [{ data: [[5, 108]] }], plotHeight);
  assert.ok(narrow.min < 60 && narrow.max > 120 && narrow.max < 235);
  assert.equal(narrow.staggered.size, 0);
});
