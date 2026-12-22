export type Schedule = {
  mode: "off" | "daily" | "weekly" | "interval" | "cron";
  hours: number;
  cron: string;
  zone: string;
};
export type TargetConfig = {
  name: string;
  type: "webdav" | "s3";
  endpoint: string;
  prefix: string;
  username: string;
  bucket: string;
  region: string;
  path_style: boolean;
  allow_http: boolean;
  enabled: boolean;
  realtime: boolean;
  schedule: Schedule;
};
export const defaults: TargetConfig = {
  name: "",
  type: "webdav",
  endpoint: "",
  prefix: "",
  username: "",
  bucket: "",
  region: "us-east-1",
  path_style: true,
  allow_http: false,
  enabled: true,
  realtime: true,
  schedule: {
    mode: "daily",
    hours: 6,
    cron: "0 3 * * *",
    zone: "Asia/Shanghai",
  },
};
export function clockCron(clock: string, day: string) {
  const [hour, minute] = clock.split(":").map(Number);
  return [minute, hour, "*", "*", day].join(" ");
}
export function bytes(n: number) {
  if (!n) return "0 B";
  const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (
    (n / 1024 ** unit).toFixed(unit ? 1 : 0) +
    " " +
    ["B", "KB", "MB", "GB", "TB"][unit]
  );
}
export function scheduleName(c: TargetConfig) {
  const s = c.schedule;
  const [m, h, , , d] = s.cron.split(" ");
  const clock = h?.padStart(2, "0") + ":" + m?.padStart(2, "0");
  const label = {
    daily: "每天 " + clock,
    weekly: "每周" + "日一二三四五六"[Number(d)] + " " + clock,
    off: "",
    interval: "每 " + s.hours + " 小时",
    cron: s.cron,
  }[s.mode];
  return (
    [c.realtime ? "实时" : "", label].filter(Boolean).join(" + ") || "仅手动"
  );
}
