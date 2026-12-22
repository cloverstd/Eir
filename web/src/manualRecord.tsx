import { useRef, useState } from "react";
import { glucoseTiming, meals } from "./glucoseDomain";
import { observationPath, type ManualMetric } from "./healthDomain";
import { GlucoseFields } from "./glucose";
import { metricTheme } from "./lib/metricTheme";
import { api } from "./api";
import type { Row } from "./api";
import { DateField } from "./components/DatePicker";
import { SelectField } from "./components/forms";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { Textarea } from "./components/ui/textarea";
import { Alert, AlertDescription } from "./components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./components/ui/dialog";

export function ManualRecordDialog({
  kind,
  record,
  members,
  member,
  busy,
  action,
  onClose,
}: {
  kind: ManualMetric;
  record?: Row;
  members: Row[];
  member: string;
  busy: boolean;
  action: (fn: () => Promise<unknown>, message?: string) => Promise<void>;
  onClose: () => void;
}) {
  const glucose = kind === "blood_glucose";
  const name = glucose ? "血糖" : "腰围";
  const unit = glucose ? "mmol/L" : "cm";
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [measuredAt] = useState(() =>
    new Date(
      (record ? Date.parse(record.measured_at) : Date.now()) +
        8 * 60 * 60 * 1000,
    )
      .toISOString()
      .slice(0, 16),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting.current) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {record ? "编辑" : "记录"}
            {name}
          </DialogTitle>
          <DialogDescription>
            {record?.source === "device"
              ? "修改仅在 Eir 生效，血糖仪保留原始记录。"
              : record
                ? "保存后将更新这条记录。"
                : `单位为 ${unit}，可补录历史测量。每次保存为一条独立记录。`}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (submitting.current || busy) return;
            const fields = new FormData(event.currentTarget);
            const selected =
              record?.member_id ?? String(fields.get("member_id") || "");
            if (!members.some((m) => m.id === selected)) {
              setError("请选择家庭成员");
              return;
            }
            submitting.current = true;
            setSaving(true);
            setError("");
            try {
              await action(async () => {
                try {
                  await api(
                    observationPath(selected, record),
                    record ? "PUT" : "POST",
                    {
                      kind,
                      unit,
                      ...(glucose && {
                        glucose_timing: fields.get("glucose_timing") || null,
                        meal: fields.get("meal") || null,
                      }),
                      value: Number(fields.get("value")),
                      measured_at:
                        record && fields.get("measured_at") === measuredAt
                          ? record.measured_at
                          : new Date(
                              `${fields.get("measured_at")}:00+08:00`,
                            ).toISOString(),
                      notes: String(fields.get("notes") || ""),
                    },
                  );
                  onClose();
                } catch (cause) {
                  setError(
                    cause instanceof Error ? cause.message : String(cause),
                  );
                  throw cause;
                }
              }, `${name}已保存`);
            } finally {
              submitting.current = false;
              setSaving(false);
            }
          }}
        >
          <fieldset disabled={busy || saving} className="grid min-w-0 gap-4">
            <Label className="grid gap-2">
              家庭成员
              <SelectField
                name="member_id"
                required
                disabled={!!record}
                defaultValue={
                  record?.member_id ??
                  (members.some((m) => m.id === member) ? member : "")
                }
              >
                <option value="" disabled>
                  请选择成员
                </option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
            </Label>
            <Label className="grid gap-2">
              {name}（{unit}）
              <Input
                name="value"
                type="number"
                inputMode="decimal"
                step="any"
                min={glucose ? 0.1 : 10}
                max={glucose ? 100 : 400}
                defaultValue={record?.value}
                required
              />
            </Label>
            {glucose && <GlucoseFields record={record ?? null} />}
            <Label className="grid gap-2">
              测量时间（上海时间）
              <DateField
                name="measured_at"
                type="datetime-local"
                required
                defaultValue={measuredAt}
              />
            </Label>
            <Label className="grid gap-2">
              备注（可选）
              <Textarea
                name="notes"
                defaultValue={record?.notes}
                maxLength={4000}
                rows={2}
              />
            </Label>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button type="submit">
                {saving ? "正在保存…" : `保存${name}`}
              </Button>
            </div>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ManualReading({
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
  const timing = row.kind === "blood_glucose" ? glucoseTiming(row) : null;
  return (
    <article className="space-y-1 py-3 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-medium">
          <span
            className="size-2 rounded-full"
            style={{
              background: timing?.color ?? metricTheme.waist.chartColor,
            }}
          />
          {memberName && (
            <span className="max-w-32 truncate">{memberName}</span>
          )}
          {timing?.name ?? (memberName ? null : "腰围")}
          {timing && row.meal && ` · ${meals[row.meal]}`}
        </span>
        <span className="text-sm tabular-nums">
          <strong className="text-lg">{row.value}</strong>{" "}
          {timing ? "mmol/L" : "cm"}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between text-xs text-muted-foreground">
        <span>
          <time dateTime={row.measured_at}>{time}</time>
          {row.source === "device" && " · 血糖仪"}
        </span>
        {children}
      </div>
      {row.notes && (
        <p className="break-words text-sm text-muted-foreground">{row.notes}</p>
      )}
    </article>
  );
}
