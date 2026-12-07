import { shanghaiDay } from "./dateDomain";

export const metricNames = {
  weight: "体重",
  body_fat: "体脂率",
  bmi: "BMI",
  blood_pressure: "血压",
  waist: "腰围",
  heart_rate: "心率",
};
export type ShareMetric = keyof typeof metricNames;
export const palettes = {
  清透水彩: ["#f5f7ee", "#254e48", "#c6e4da"],
  日式动漫: ["#fff6f5", "#563159", "#ffd8df"],
  中国古典水墨: ["#f3eddf", "#35483c", "#d5d7c4"],
  复古旅行海报: ["#fff1d7", "#5a3529", "#efc387"],
  运动杂志: ["#f0f6e7", "#20382d", "#c6ec79"],
  极简几何: ["#f3f1fa", "#353157", "#d8d4f0"],
};
export type PosterStyle = keyof typeof palettes;
export type PosterSize = "phone" | "square";
export interface PosterAnalysis {
  draft_id: string;
  positive: string;
  attention: string;
  latest: Partial<
    Record<ShareMetric, { value: string; at: string; unit: string }>
  >;
}

export async function renderPoster(
  image: string,
  size: PosterSize,
  style: PosterStyle,
  range: string,
  metrics: ShareMetric[],
  report: PosterAnalysis,
): Promise<Blob> {
  const art = new Image();
  art.crossOrigin = "anonymous";
  art.referrerPolicy = "no-referrer";
  art.src = image;
  try {
    await art.decode();
  } catch {
    throw new Error("插画加载失败，请检查图片地址和生图服务的跨域读取设置");
  }
  const phone = size === "phone";
  const canvas = document.createElement("canvas");
  canvas.width = phone ? 1179 : 1024;
  canvas.height = phone ? 2556 : 1024;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器无法导出海报");
  const scale = canvas.width / 1024;
  ctx.scale(scale, scale);
  const height = canvas.height / scale;
  const [paper, ink, tint] = palettes[style];
  const family =
    style === "中国古典水墨" ? '"Songti SC", serif' : "system-ui, sans-serif";
  function label(
    text: string,
    x: number,
    y: number,
    fontSize: number,
    bold = false,
  ) {
    ctx!.font = (bold ? "bold " : "") + fontSize + "px " + family;
    ctx!.fillStyle = ink;
    ctx!.fillText(text, x, y);
  }
  function paragraph(
    text: string,
    x: number,
    y: number,
    width: number,
    available: number,
  ) {
    for (let font = phone ? 36 : 28; font >= 14; font--) {
      ctx!.font = font + "px " + family;
      const lines: string[] = [];
      let line = "";
      for (const char of Array.from(text.trim().replace(/\s+/g, " "))) {
        if (line && ctx!.measureText(line + char).width > width) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
      lines.push(line);
      const leading = font * 1.45;
      if (lines.length * leading <= available) {
        lines.forEach((v, i) => label(v, x, y + font + i * leading, font));
        return;
      }
    }
    throw new Error("分析文字过长，请重新生成");
  }
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 1024, height);
  const hero = phone ? 860 : 252;
  const ratio = Math.max(1024 / art.naturalWidth, hero / art.naturalHeight);
  const cropW = 1024 / ratio,
    cropH = hero / ratio;
  ctx.drawImage(
    art,
    (art.naturalWidth - cropW) / 2,
    (art.naturalHeight - cropH) / 2,
    cropW,
    cropH,
    0,
    0,
    1024,
    hero,
  );
  const margin = 48;
  label("健康手记", margin, hero + (phone ? 108 : 68), phone ? 76 : 54, true);
  label(range, margin, hero + (phone ? 165 : 114), phone ? 31 : 25);
  const start = hero + (phone ? 228 : 150);
  const cols = phone ? 2 : 3;
  const colWidth = (1024 - 2 * margin) / cols;
  const rowHeight = phone ? 150 : 116;
  metrics.forEach((metric, i) => {
    const x = margin + (i % cols) * colWidth,
      y = start + Math.floor(i / cols) * rowHeight;
    const reading = report.latest[metric];
    label(metricNames[metric], x, y, phone ? 31 : 24);
    label(
      reading ? reading.value + " " + reading.unit : "本期无记录",
      x,
      y + (phone ? 55 : 43),
      phone ? 44 : 34,
      true,
    );
    if (reading)
      label(
        shanghaiDay(Date.parse(reading.at)),
        x,
        y + (phone ? 94 : 76),
        phone ? 24 : 20,
      );
  });
  const top = start + Math.ceil(metrics.length / cols) * rowHeight + 4;
  ctx.fillStyle = tint;
  ctx.fillRect(0, top, 1024, height - top);
  const observations = [
    ["积极变化", report.positive],
    ["值得关注", report.attention],
  ];
  observations.forEach(([name, text], i) => {
    const width = phone ? 928 : 434;
    const block = phone ? (height - top - 32) / 2 : height - top - 32;
    const x = margin + (phone ? 0 : i * 484),
      y = top + 18 + (phone ? i * block : 0);
    label(name, x, y + (phone ? 52 : 38), phone ? 38 : 30, true);
    paragraph(text, x, y + (phone ? 72 : 52), width, block - (phone ? 88 : 62));
  });
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("PNG 导出失败"))),
      "image/png",
    ),
  );
}
