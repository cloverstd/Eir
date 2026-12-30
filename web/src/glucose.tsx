import { useState } from "react";
import type { Row } from "./api";
import type { ChartSeries } from "./chartDomain";
import { personalReference } from "./chartDomain";
import { TimeSeriesChart } from "./components/TimeSeriesChart";
import { Button } from "./components/ui/button";
import { glucoseTimings, meals } from "./glucoseDomain";

const choiceClass =
  "flex min-h-10 cursor-pointer items-center justify-center rounded-lg border text-sm font-medium has-checked:border-primary has-checked:bg-primary/10 has-checked:text-primary has-focus-visible:ring-2 has-focus-visible:ring-ring";

export function GlucoseFields({ record }: { record: Row | null }) {
  const device = record?.source === "device";
  const choices = device
    ? [{ id: "", name: "未标注" }, ...glucoseTimings]
    : glucoseTimings;
  const [timing, setTiming] = useState(record?.glucose_timing ?? "");
  const [invalid, setInvalid] = useState(false);
  const [meal, setMeal] = useState(record?.meal ?? "");
  return (
    <div className="col-span-full space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">测量时段</legend>
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
          {choices.map((t) => (
            <label
              className={t.id ? choiceClass : choiceClass + " col-span-full"}
              key={t.id}
            >
              <input
                type="radio"
                required
                className="sr-only"
                name="glucose_timing"
                value={t.id}
                checked={timing === t.id}
                onInvalid={(e) => {
                  e.preventDefault();
                  setInvalid(true);
                  if (t.id === "fasting") e.currentTarget.focus();
                }}
                onChange={() => {
                  setInvalid(false);
                  setTiming(t.id);
                  if (!t.id || t.id === "fasting") setMeal("");
                }}
              />
              {t.name}
            </label>
          ))}
        </div>
        {invalid && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            请选择测量时段。
          </p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          “餐后”表示间隔未知。餐一、餐二、餐三分别指餐后 1、2、3 小时。
        </p>
      </fieldset>
      {timing && timing !== "fasting" && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">餐次（选填）</legend>
          <div className="grid grid-cols-4 gap-1.5">
            {Object.entries({ "": "不填", ...meals }).map(([id, name]) => (
              <label key={id} className={choiceClass}>
                <input
                  type="radio"
                  name="meal"
                  className="sr-only"
                  value={id}
                  checked={meal === id}
                  onChange={() => setMeal(id)}
                />
                {name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}

export function GlucoseFilter({
  timing,
  onChange,
}: {
  timing: string;
  onChange: (timing: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="筛选血糖时段"
      className="grid grid-cols-7 gap-1"
    >
      {[{ id: "", name: "全部", color: "" }, ...glucoseTimings].map((t) => (
        <Button
          key={t.id}
          aria-pressed={timing === t.id}
          variant="outline"
          className="gap-1 rounded-lg px-0 text-xs aria-pressed:border-primary aria-pressed:bg-primary/10 sm:text-sm"
          onClick={() => onChange(t.id)}
        >
          {t.color && (
            <span
              className="size-2 rounded-full max-[380px]:hidden"
              style={{ background: t.color }}
            />
          )}
          {t.name}
        </Button>
      ))}
    </div>
  );
}

export function GlucoseChart({
  member,
  series,
  timing,
  onChange,
}: {
  member: Row;
  series: ChartSeries[];
  timing: string;
  onChange: (timing: string) => void;
}) {
  return (
    <>
      <GlucoseFilter timing={timing} onChange={onChange} />
      {series.length > 0 && (
        <TimeSeriesChart
          series={series}
          reference={personalReference("blood_glucose", member, timing)}
          unit="mmol/L"
          label="血糖逐次测量趋势"
          individualReadings
        />
      )}
    </>
  );
}
