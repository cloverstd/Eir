import { useState } from "react";
import type { Row } from "./api";
import type { ChartSeries } from "./chartDomain";
import { TimeSeriesChart } from "./components/TimeSeriesChart";
import { Button } from "./components/ui/button";
import { glucoseTiming, glucoseTimings, meals } from "./glucoseDomain";

const choiceClass =
  "flex min-h-10 cursor-pointer items-center justify-center rounded-lg border text-sm font-medium has-checked:border-primary has-checked:bg-primary/10 has-checked:text-primary has-focus-visible:ring-2 has-focus-visible:ring-ring";

export function GlucoseFields({ record }: { record: Row | null }) {
  const [timing, setTiming] = useState(record?.glucose_timing ?? "");
  const [invalid, setInvalid] = useState(false);
  const [meal, setMeal] = useState(record?.meal ?? "");
  return (
    <div className="col-span-full space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">测量时段</legend>
        <div className="grid grid-cols-4 gap-1.5">
          {glucoseTimings.map((t) => (
            <label className={choiceClass} key={t.id}>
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
                  if (t.id === "fasting") setMeal("");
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
          餐一、餐二、餐三分别指餐后 1、2、3 小时。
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
      className="grid grid-cols-5 gap-1"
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
              className="size-2 rounded-full"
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
  series,
  timing,
  onChange,
}: {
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
          unit="mmol/L"
          label="血糖逐次测量趋势"
          individualReadings
        />
      )}
    </>
  );
}

export function GlucoseReading({
  row,
  time,
  memberName,
  children,
}: {
  row: Row;
  time: string;
  memberName?: string;
  children: React.ReactNode;
}) {
  const timing = glucoseTiming(row);
  return (
    <article className="space-y-1 py-3 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-medium">
          <span
            className="size-2 rounded-full"
            style={{ background: timing.color }}
          />
          {memberName && (
            <span className="max-w-32 truncate">{memberName}</span>
          )}
          {timing.name}
          {row.meal && ` · ${meals[row.meal]}`}
        </span>
        <span className="text-sm tabular-nums">
          <strong className="text-lg">{row.value}</strong> mmol/L
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between text-xs text-muted-foreground">
        <time dateTime={row.measured_at}>{time}</time>
        {children}
      </div>
      {row.notes && (
        <p className="break-words text-sm text-muted-foreground">{row.notes}</p>
      )}
    </article>
  );
}
