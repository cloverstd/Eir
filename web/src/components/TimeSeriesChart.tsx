import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import type { LineSeriesOption } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
  VisualMapPiecewiseComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { useIsMobile } from "../hooks/use-mobile";
import type { ChartSeries, Reference, TimeRange } from "../chartDomain";
import {
  referenceAxis,
  referenceDescription,
  referenceRange,
  seriesExtrema,
} from "../chartDomain";
import { weekendAndHolidayPieces } from "../dateDomain";

echarts.use([
  LineChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  VisualMapPiecewiseComponent,
  CanvasRenderer,
]);
const defaultColors = ["#2563eb", "#f43f5e", "#0d9488", "#7c3aed", "#f97316"];
const calendarHighlightColor = "#f97316";
const extremaColors = { max: "#ea580c", min: "#2563eb" };
const chartDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai" });
const chartWeekday = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  weekday: "long",
});
const chartClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  timeStyle: "medium",
  hourCycle: "h23",
});
const time = (value: number) =>
  `${chartDate.format(value)} ${chartWeekday.format(value)} ${chartClock.format(value)}`;
const escape = (value: unknown) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

function hexToRgba(hex: string, alpha: number) {
  const m = hex.match(/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i);
  if (!m) return `rgba(37, 99, 235, ${alpha})`;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

type Props = {
  series: ChartSeries[];
  unit: string;
  label: string;
  memberName?: string;
  reference?: Reference;
  missingHeight?: boolean;
  range?: TimeRange;
  domain?: TimeRange;
  showExtrema?: boolean;
  individualReadings?: boolean;
  highlightWeekendsAndHolidays?: boolean;
  rightAxis?: { name: string; unit: string };
  accentColor?: string;
};

export function TimeSeriesChart({
  series,
  unit,
  label,
  memberName,
  reference,
  missingHeight,
  range,
  domain,
  showExtrema,
  individualReadings,
  highlightWeekendsAndHolidays,
  rightAxis,
  accentColor,
}: Props) {
  const mobile = useIsMobile();
  const ref = useRef<HTMLDivElement>(null),
    chartRef = useRef<echarts.ECharts | null>(null);
  const legendSelection = useRef<Record<string, boolean>>({});
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const palette = accentColor
      ? [accentColor, "#64748b", ...defaultColors.filter((c) => c !== accentColor)]
      : defaultColors;
    const times = series.flatMap((s) => s.data.map((p) => p[0]));
    const first = times.length
      ? times.reduce((a, b) => Math.min(a, b), Infinity)
      : Date.now() - 86400000;
    const last = times.length
      ? times.reduce((a, b) => Math.max(a, b), -Infinity)
      : Date.now();
    const bounds = range ||
      domain || {
        from: first,
        to: last === first ? last + 60000 : last,
      };
    const plottedSeries = series
      .map((s) => {
        const data = range
          ? s.data.filter(([stamp]) => stamp >= range.from && stamp <= range.to)
          : s.data;
        return { s, data, extrema: seriesExtrema(data, bounds) };
      })
      .filter(
        ({ s, data }) =>
          s.axis !== "right" || data.some(([, value]) => value !== null),
      );
    const rightSeriesIds = new Set(
      plottedSeries.filter(({ s }) => s.axis === "right").map(({ s }) => s.id),
    );
    const seriesColors = plottedSeries.map(
      ({ s }, index) => s.color || palette[index % palette.length],
    );
    const calendarPieces = highlightWeekendsAndHolidays
      ? weekendAndHolidayPieces(
          Math.max(bounds.from, first),
          Math.min(bounds.to, last),
        )
      : [];
    const showRightAxis = Boolean(rightAxis && rightSeriesIds.size);
    const top = 26;
    const bottom = 58;
    const axis = reference?.upperExclusive
      ? referenceAxis(
          reference,
          plottedSeries.map(({ s, data }) => ({ axis: s.axis, data })),
          Math.max(1, chart.getHeight() - top - bottom),
        )
      : undefined;
    const edgeStyle = { color: "#334155", fontWeight: 600, fontSize: 11 };
    const offset = axis?.staggered.size
      ? Math.max(...axis.edges.map((value) => String(+value.toFixed(2)).length)) * 7 + 4
      : 0;
    const singleSeriesFill =
      plottedSeries.length === 1 && !axis && !individualReadings;
    const bands = plottedSeries.map(({ s }, index) =>
      s.diastolic ? reference?.diastolicBand : index === 0 ? reference?.band : undefined,
    );
    const legendLabels = new Map<string, string>();
    if (axis) {
      plottedSeries.forEach(({ s }, index) => {
        const band = bands[index];
        if (band) legendLabels.set(s.name, `${s.name}  ${referenceRange(band)}`);
      });
    }
    const extremaSeries = (): LineSeriesOption => {
      let min = Infinity;
      let max = -Infinity;
      for (const { s, extrema } of plottedSeries) {
        if (!extrema || legendSelection.current[s.name] === false) continue;
        min = Math.min(min, extrema.min);
        max = Math.max(max, extrema.max);
      }
      // Keep the chart-wide markers independent of the individual legend entries.
      return {
        id: "extrema-markers",
        type: "line",
        data: [],
        silent: true,
        markLine: {
          silent: true,
          symbol: "none",
          precision: -1,
          lineStyle: { type: [5, 7], width: 1.5 },
          label: { fontSize: 10, formatter: ({ name }) => name },
          data:
            min === Infinity
              ? []
              : [
                  {
                    yAxis: max,
                    name: `最高 ${max} ${unit}`,
                    lineStyle: { color: extremaColors.max },
                    label: { position: "insideEndTop", color: extremaColors.max },
                  },
                  {
                    yAxis: min,
                    name: `最低 ${min} ${unit}`,
                    lineStyle: { color: extremaColors.min, dashOffset: 6 },
                    label: { position: "insideStartTop", color: extremaColors.min },
                  },
                ],
        },
      };
    };
    chart.setOption(
      {
        animation: false,
        color: palette,
        textStyle: {
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif',
          fontSize: 11,
        },
        grid: {
          left: axis ? Math.max(52, offset * 2 + 8) : mobile ? 42 : 52,
          right: showRightAxis ? (mobile ? 42 : 52) : mobile ? 14 : 22,
          top,
          bottom,
        },
        legend: {
          selected: legendSelection.current,
          formatter: (name: string) => legendLabels.get(name) ?? name,
          ...(individualReadings && {
            selectedMode: false,
            data: plottedSeries.map(({ s }) => s.name),
          }),
          type: "scroll",
          bottom: 0,
          itemWidth: 14,
          itemHeight: 7,
          icon: "roundRect",
          textStyle: { color: "#64748b", fontSize: 11 },
        },
        visualMap: calendarPieces.length
          ? plottedSeries.map(({ s }, index) => ({
              id: `calendar-${s.id}`,
              type: "piecewise",
              show: false,
              seriesId: s.id,
              dimension: 0,
              pieces: calendarPieces,
              inRange: { color: calendarHighlightColor },
              outOfRange: { color: seriesColors[index] },
            }))
          : [],
        tooltip: {
          trigger: "axis",
          confine: true,
          appendToBody: false,
          backgroundColor: "rgba(255, 255, 255, 0.96)",
          borderColor: "#e2e8f0",
          borderWidth: 1,
          padding: [10, 12],
          textStyle: { color: "#0f172a", fontSize: 12 },
          extraCssText:
            "border-radius: 12px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);",
          axisPointer: {
            lineStyle: { color: "#cbd5e1", type: "dashed" },
          },
          formatter: (params: any) => {
            const values = Array.isArray(params) ? params : [params];
            const stamp = values[0]?.value?.[0];
            return (
              `<div style="font-weight:600;margin-bottom:2px;color:#0f172a">${escape(memberName || label)}</div>` +
              `<div style="font-size:11px;color:#64748b;margin-bottom:6px">${escape(stamp ? time(stamp) : "")}</div>` +
              values
                .map((p: any) => {
                  const seriesUnit =
                    rightAxis && rightSeriesIds.has(p.seriesId)
                      ? rightAxis.unit
                      : unit;
                  return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;line-height:1.6"><span>${p.marker}${escape(p.seriesName)}</span><strong style="font-variant-numeric:tabular-nums">${p.value?.[1] == null ? "—" : escape(p.value[1])} ${escape(seriesUnit)}</strong></div>`;
                })
                .join("")
            );
          },
        },
        xAxis: {
          type: "time",
          min: bounds.from,
          max: bounds.to,
          splitNumber: mobile ? 3 : 4,
          axisLine: { lineStyle: { color: "#e2e8f0" } },
          axisTick: { show: false },
          axisLabel: {
            hideOverlap: true,
            color: "#64748b",
            margin: 10,
            formatter: (value: number) =>
              new Date(value).toLocaleDateString("zh-CN", {
                timeZone: "Asia/Shanghai",
                month: "numeric",
                day: "numeric",
              }) +
              "\n" +
              new Date(value).toLocaleTimeString("zh-CN", {
                timeZone: "Asia/Shanghai",
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              }),
          },
        },
        yAxis: [
          {
            id: "primary",
            type: "value",
            name: unit,
            nameTextStyle: { color: "#94a3b8", padding: [0, 0, 0, -8] },
            position: "left",
            scale: true,
            axisLabel: {
              customValues: axis?.ticks,
              color: "#64748b",
              rich: {
                edge: edgeStyle,
                offset: { ...edgeStyle, padding: [0, offset, 0, 0] },
              },
              formatter: (value: number) => {
                if (axis?.edges.includes(value)) {
                  const style = axis.staggered.has(value) ? "offset" : "edge";
                  return `{${style}|${+value.toFixed(2)}}`;
                }
                return value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
              },
            },
            axisTick: { show: false, customValues: axis?.ticks },
            splitLine: { lineStyle: { color: "#eef2f6", type: "dashed" } },
            min: axis?.min ?? (reference
              ? ({ min }: { min: number }) =>
                  Math.floor(Math.min(min, reference.band[0]) - 1)
              : undefined),
            max: axis?.max ?? (reference
              ? ({ max }: { max: number }) =>
                  Math.ceil(Math.max(max, reference.band[1]) + 1)
              : undefined),
          },
          ...(rightAxis
            ? [
                {
                  id: "secondary",
                  type: "value",
                  name: rightAxis.name,
                  nameTextStyle: { color: "#94a3b8" },
                  position: "right" as const,
                  show: showRightAxis,
                  scale: true,
                  minInterval: 0.01,
                  axisLabel: {
                    color: "#64748b",
                    formatter: (value: number) =>
                      value.toLocaleString("zh-CN", {
                        maximumFractionDigits: 2,
                      }),
                  },
                  splitLine: { show: false },
                },
              ]
            : []),
        ],
        series: plottedSeries
          .map<LineSeriesOption>(({ s, data, extrema }, index) => {
            const lineColor = seriesColors[index];
            const band = bands[index];
            const shade = reference?.diastolicBand ? lineColor : "#059669";
            return {
              id: s.id,
              name: s.name,
              type: "line",
              yAxisIndex: rightAxis && s.axis === "right" ? 1 : 0,
              data,
              showSymbol: individualReadings || s.data.length < 80,
              symbolSize: 6,
              markPoint: extrema?.points.length
                ? {
                    z: 6, // Keep the white outline above the weight guide lines.
                    silent: true,
                    symbol: "circle",
                    symbolSize: 10,
                    label: { show: false },
                    itemStyle: { borderColor: "#fff", borderWidth: 2 },
                    data: extrema.points.map(({ coord, kind }) => ({
                      name: kind === "max" ? "最高" : "最低",
                      coord,
                      itemStyle: { color: extremaColors[kind] },
                    })),
                  }
                : undefined,
              connectNulls: false,
              smooth: individualReadings ? false : 0.35,
              smoothMonotone: "x",
              itemStyle: { color: lineColor },
              lineStyle: {
                width: 2.25,
                type: s.lineType || "solid",
                cap: "round",
                join: "round",
              },
              ...(singleSeriesFill
                ? {
                    areaStyle: {
                      color: {
                        type: "linear" as const,
                        x: 0,
                        y: 0,
                        x2: 0,
                        y2: 1,
                        colorStops: [
                          { offset: 0, color: hexToRgba(lineColor, 0.14) },
                          { offset: 1, color: hexToRgba(lineColor, 0.01) },
                        ],
                      },
                    },
                  }
                : {}),
              markArea: band
                ? {
                    silent: true,
                    label: { show: false },
                    itemStyle: {
                      color: axis ? hexToRgba(shade, 0.12) : "rgba(16, 185, 129, 0.08)",
                      borderColor: hexToRgba(shade, 0.4),
                      borderWidth: axis ? 1 : 0,
                    },
                    data: [[{ yAxis: band[0] }, { yAxis: band[1] }]],
                  }
                : undefined,
            };
          })
          .concat(showExtrema ? [extremaSeries()] : []),
      },
      // A series ID can survive a change of member or glucose filter.
      // Rebuild its markers too, so omitted bands never persist from the old view.
      { notMerge: true, silent: true },
    );
    const onLegendChange = (event: unknown) => {
      const { selected } = event as { selected: Record<string, boolean> };
      legendSelection.current = selected;
      if (showExtrema)
        chart.setOption({ series: [extremaSeries()] }, { silent: true });
    };
    chart.on("legendselectchanged", onLegendChange);
    return () => {
      if (!chart.isDisposed()) chart.off("legendselectchanged", onLegendChange);
    };
  }, [
    series,
    unit,
    label,
    memberName,
    reference,
    showExtrema,
    individualReadings,
    highlightWeekendsAndHolidays,
    rightAxis,
    accentColor,
    mobile,
    range?.from,
    range?.to,
    domain?.from,
    domain?.to,
  ]);
  return (
    <>
      <div
        ref={ref}
        className="h-68 w-full min-w-0 sm:h-80"
        role="img"
        aria-label={
          reference?.upperExclusive
            ? `${label} · ${reference.label} · ${referenceDescription(reference, unit)}`
            : label
        }
      />
      {missingHeight && (
        <p className="mt-1 text-center text-xs text-muted-foreground">
          缺少有效身高，暂不显示体重参考带。
        </p>
      )}
      {reference?.upperExclusive && !reference.diastolicBand && (
        <p className="mt-1 text-center text-xs leading-5 text-muted-foreground">
          <a
            href={reference.url}
            target="_blank"
            rel="noreferrer"
            className="underline decoration-dotted underline-offset-4"
          >
            {reference.label}
          </a>
        </p>
      )}
    </>
  );
}
