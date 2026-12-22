import test from "node:test";
import assert from "node:assert/strict";
import {
  bytes,
  defaults,
  clockCron,
  scheduleName,
} from "../src/backupDomain.ts";
test("backup schedule and space labels", () => {
  assert.equal(scheduleName(defaults), "实时 + 每天 03:00");
  const weekly = {
    ...defaults,
    schedule: {
      ...defaults.schedule,
      mode: "weekly",
      cron: clockCron("19:08", "0"),
    },
  };
  assert.equal(scheduleName(weekly), "实时 + 每周日 19:08");
  assert.equal(
    scheduleName({
      ...defaults,
      realtime: false,
      schedule: { mode: "off", cron: "" },
    }),
    "仅手动",
  );
  assert.equal(bytes(1024), "1.0 KB");
});
