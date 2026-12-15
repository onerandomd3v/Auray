import { UnprocessableEntityException } from "@nestjs/common";

export const REPORTING_TIMEZONE = "Africa/Lagos";
export const REPORTING_PRESETS = ["today", "this_week", "this_month", "last_7_days", "last_30_days"] as const;
export type ReportingPreset = (typeof REPORTING_PRESETS)[number];
export type TrendGrain = "day" | "week" | "month";
export type ReportingPeriod = Readonly<{
  key: ReportingPreset | "custom";
  timezone: typeof REPORTING_TIMEZONE;
  from: Date;
  to: Date;
  complete: boolean;
  comparison: Readonly<{ from: Date; to: Date }>;
  calendarDays: number;
}>;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const dateParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: REPORTING_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function parseReportingPeriod(query: Readonly<Record<string, unknown>>, asOf: Date): ReportingPeriod {
  if (!(asOf instanceof Date) || !Number.isFinite(asOf.getTime())) throw invalid();
  const hasPeriod = Object.hasOwn(query, "period");
  const hasFrom = Object.hasOwn(query, "from");
  const hasTo = Object.hasOwn(query, "to");
  if (hasPeriod && (hasFrom || hasTo) || hasFrom !== hasTo) throw invalid();

  const localNow = zonedParts(asOf);
  let key: ReportingPeriod["key"];
  let from: Date;
  let to = new Date(asOf.getTime());
  let complete = false;
  let comparisonTo: Date;

  if (hasFrom && hasTo) {
    const startDate = parseDate(query.from);
    const endDate = parseDate(query.to);
    const today = { year: localNow.year, month: localNow.month, day: localNow.day };
    const startDay = utcDay(startDate);
    const endDay = utcDay(endDate);
    const count = Math.round((endDay - startDay) / DAY_MS) + 1;
    if (count < 1 || count > 366 || endDay > utcDay(today)) throw invalid();
    from = localMidnight(startDate);
    to = localMidnight(addDays(endDate, 1));
    key = "custom";
    complete = to.getTime() <= asOf.getTime();
    comparisonTo = new Date(from.getTime());
  } else {
    const rawPreset = hasPeriod ? query.period : "last_30_days";
    if (typeof rawPreset !== "string" || !REPORTING_PRESETS.includes(rawPreset as ReportingPreset)) throw invalid();
    const preset = rawPreset as ReportingPreset;
    key = preset;
    const today = { year: localNow.year, month: localNow.month, day: localNow.day };
    if (preset === "today") from = localMidnight(today);
    else if (preset === "this_week") from = localMidnight(mondayOf(today));
    else if (preset === "this_month") from = localMidnight({ ...today, day: 1 });
    else from = localMidnight(addDays(today, preset === "last_7_days" ? -6 : -29));

    if (preset === "today") comparisonTo = localInstant({ ...addDays(today, -1), hour: localNow.hour, minute: localNow.minute, second: localNow.second, millisecond: asOf.getUTCMilliseconds() });
    else if (preset === "this_week") {
      const priorWeekDate = addDays(today, -7);
      comparisonTo = localInstant({ ...priorWeekDate, hour: localNow.hour, minute: localNow.minute, second: localNow.second, millisecond: asOf.getUTCMilliseconds() });
    }
    else if (preset === "this_month") {
      const priorMonth = addMonths({ ...today, day: localNow.day }, -1);
      comparisonTo = localInstant({ ...priorMonth, hour: localNow.hour, minute: localNow.minute, second: localNow.second, millisecond: asOf.getUTCMilliseconds() });
    } else comparisonTo = new Date(from.getTime());
  }

  const duration = to.getTime() - from.getTime();
  const comparisonFrom = new Date(comparisonTo.getTime() - duration);
  const comparison = { from: comparisonFrom, to: comparisonTo };
  return { key, timezone: REPORTING_TIMEZONE, from, to, complete, comparison, calendarDays: localCalendarDayCount(from, to) };
}

export function resolveTrendGrain(period: ReportingPeriod, requested?: unknown): TrendGrain {
  if (requested === undefined) {
    return period.calendarDays <= 62 ? "day" : period.calendarDays <= 180 ? "week" : "month";
  }
  if (typeof requested !== "string" || !["day", "week", "month"].includes(requested)) throw invalid();
  const grain = requested as TrendGrain;
  if (grain === "day" && period.calendarDays > 62 || grain === "week" && period.calendarDays > 180) throw invalid();
  return grain;
}

export type ReportingBucket = Readonly<{ label: string; from: Date; to: Date }>;
export function reportingBuckets(period: ReportingPeriod, grain: TrendGrain): ReportingBucket[] {
  const buckets: ReportingBucket[] = [];
  if (period.from.getTime() === period.to.getTime()) return buckets;
  let cursor = period.from;
  while (cursor < period.to) {
    const local = zonedParts(cursor);
    const date = { year: local.year, month: local.month, day: local.day };
    let boundary: Date;
    let label: string;
    if (grain === "day") {
      label = dateString(date);
      boundary = localMidnight(addDays(date, 1));
    } else if (grain === "week") {
      const start = mondayOf(date);
      label = dateString(start);
      boundary = localMidnight(addDays(start, 7));
    } else {
      const start = { year: date.year, month: date.month, day: 1 };
      label = dateString(start);
      boundary = localMidnight(addMonths(start, 1));
    }
    const bucketTo = new Date(Math.min(boundary.getTime(), period.to.getTime()));
    buckets.push({ label, from: new Date(cursor), to: bucketTo });
    cursor = bucketTo;
  }
  return buckets;
}

export function periodMetadata(period: ReportingPeriod) {
  return {
    period: { key: period.key, timezone: period.timezone, from: period.from.toISOString(), to: period.to.toISOString(), complete: period.complete },
    comparison: { from: period.comparison.from.toISOString(), to: period.comparison.to.toISOString() },
  };
}

function invalid(): UnprocessableEntityException { return new UnprocessableEntityException({ code: "VALIDATION_FAILED", message: "The analytics query is invalid." }); }
function parseDate(value: unknown): DateParts {
  if (typeof value !== "string") throw invalid();
  const match = DATE.exec(value);
  if (!match) throw invalid();
  const result = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const check = new Date(Date.UTC(result.year, result.month - 1, result.day));
  if (check.getUTCFullYear() !== result.year || check.getUTCMonth() + 1 !== result.month || check.getUTCDate() !== result.day) throw invalid();
  return result;
}
type DateParts = { year: number; month: number; day: number };
type WallParts = DateParts & { hour: number; minute: number; second: number; millisecond: number };
function utcDay(value: DateParts): number { return Date.UTC(value.year, value.month - 1, value.day); }
function addDays(value: DateParts, count: number): DateParts {
  const date = new Date(utcDay(value) + count * DAY_MS);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}
function addMonths(value: DateParts, count: number): DateParts {
  const monthBase = new Date(Date.UTC(value.year, value.month - 1 + count, 1));
  const year = monthBase.getUTCFullYear(); const month = monthBase.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, day: Math.min(value.day, lastDay) };
}
function mondayOf(value: DateParts): DateParts {
  const weekday = new Date(utcDay(value)).getUTCDay();
  return addDays(value, -((weekday + 6) % 7));
}
function dateString(value: DateParts): string { return `${String(value.year).padStart(4, "0")}-${String(value.month).padStart(2, "0")}-${String(value.day).padStart(2, "0")}`; }
function localMidnight(value: DateParts): Date { return localInstant({ ...value, hour: 0, minute: 0, second: 0, millisecond: 0 }); }
function localInstant(wall: WallParts): Date {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, wall.millisecond);
  let candidate = naive;
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const local = zonedParts(new Date(candidate));
    const observedAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second, wall.millisecond);
    const correction = observedAsUtc - naive;
    if (correction === 0) break;
    candidate -= correction;
  }
  return new Date(candidate);
}
function zonedParts(value: Date): WallParts {
  const parts = Object.fromEntries(dateParts.formatToParts(value).map(({ type, value: part }) => [type, Number(part)]));
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour!, minute: parts.minute!, second: parts.second!, millisecond: value.getUTCMilliseconds() };
}
function localCalendarDayCount(from: Date, to: Date): number {
  if (from.getTime() === to.getTime()) return 1;
  const a = zonedParts(from); const last = zonedParts(new Date(to.getTime() - 1));
  return Math.floor((utcDay(last) - utcDay(a)) / DAY_MS) + 1;
}
