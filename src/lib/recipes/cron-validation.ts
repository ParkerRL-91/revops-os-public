import { CronExpressionParser } from "cron-parser";

export type CronValidation = { ok: true } | { ok: false; error: string };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function previewNextRun(expr: string, from: Date = new Date()): Date | null {
  try {
    return CronExpressionParser.parse(expr.trim(), { currentDate: from, tz: "UTC" }).next().toDate();
  } catch {
    return null;
  }
}

export function validateCron(expr: string): CronValidation {
  const trimmed = typeof expr === "string" ? expr.trim() : "";
  if (!trimmed) return { ok: false, error: "Enter a cron expression with five fields, for example 0 6 * * *." };
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      ok: false,
      error: `A cron expression needs exactly five fields (minute hour day-of-month month day-of-week), but this has ${fields.length}.`,
    };
  }
  if (!previewNextRun(trimmed)) {
    return { ok: false, error: "This cron expression has an out-of-range value or never fires. Check each field." };
  }
  return { ok: true };
}

const pad = (n: string) => n.padStart(2, "0");

export function describeCron(expr: string): string {
  const raw = `Custom schedule (${expr.trim()})`;
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return raw;
  const [min, hour, dom, mon, dow] = f;
  const isNum = (s: string) => /^\d+$/.test(s);
  const every = (s: string) => s.match(/^\*\/(\d+)$/)?.[1];

  if (mon !== "*") return raw;
  if (hour === "*" && dom === "*" && dow === "*") {
    const n = every(min);
    if (n) return `Every ${n} minutes`;
    if (min === "0") return "Every hour, on the hour";
    return raw;
  }
  if (min === "0" && dom === "*" && dow === "*") {
    const n = every(hour);
    if (n) return `Every ${n} hours, on the hour`;
  }
  if (isNum(min) && isNum(hour)) {
    const time = `${pad(hour)}:${pad(min)} UTC`;
    if (dom === "*" && dow === "*") return `Every day at ${time}`;
    if (dom === "*" && isNum(dow) && Number(dow) <= 7) return `Every ${DAYS[Number(dow) % 7]} at ${time}`;
    if (isNum(dom) && dow === "*") return `On day ${dom} of every month at ${time}`;
  }
  return raw;
}

export function validateScheduleInput(input: {
  schedule: unknown;
  scheduleEnabled: unknown;
  config?: unknown;
}): string | null {
  const { schedule, scheduleEnabled } = input;
  if (schedule !== undefined && schedule !== null && typeof schedule !== "string") {
    return "Schedule must be cron text with five fields.";
  }
  const cron = typeof schedule === "string" ? schedule.trim() : "";
  if (cron) {
    const v = validateCron(cron);
    if (!v.ok) return `Invalid schedule: ${v.error}`;
  } else if (scheduleEnabled === true) {
    return "A schedule cannot be enabled without a cron expression.";
  }
  const cfgSchedule = (input.config as { schedule?: { cron?: unknown } | null } | null | undefined)?.schedule;
  const cfgCron = typeof cfgSchedule?.cron === "string" ? cfgSchedule.cron.trim() : "";
  if (cfgCron) {
    const v = validateCron(cfgCron);
    if (!v.ok) return `Invalid schedule: ${v.error}`;
  }
  return null;
}
