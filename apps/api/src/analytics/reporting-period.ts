import { UnprocessableEntityException } from "@nestjs/common";

export const REPORTING_TIMEZONE = "Africa/Lagos";
export type PeriodKey = "today" | "this_week" | "this_month" | "last_7_days" | "last_30_days" | "custom";
export type ReportingPeriod = Readonly<{ key: PeriodKey; timezone: typeof REPORTING_TIMEZONE; from: string; to: string; complete: boolean; comparison: { from: string; to: string } }>;
const DAY = 86_400_000;

/** Parse strict analytics filters and calculate Africa/Lagos calendar boundaries without using the host timezone. */
export function parseReportingPeriod(query: URLSearchParams, asOf = new Date()): ReportingPeriod {
  if (!Number.isFinite(asOf.getTime())) invalid();
  const keys = [...query.keys()];
  if (keys.some((key, i) => !["period", "from", "to"].includes(key) || query.getAll(key).length !== 1 || keys.indexOf(key) !== i)) invalid();
  const period = query.get("period"), hasFrom = query.has("from"), hasTo = query.has("to");
  if ((period && (hasFrom || hasTo)) || hasFrom !== hasTo) invalid();
  const now = localParts(asOf), today = dateText(now.year, now.month, now.day);
  let key: PeriodKey, start: Date, end = asOf;
  if (hasFrom && hasTo) {
    const from = query.get("from")!, to = query.get("to")!;
    if (!validDate(from) || !validDate(to)) invalid();
    const days = (parseDate(to) - parseDate(from)) / DAY + 1;
    if (days < 1 || days > 366) invalid();
    key = "custom"; start = localMidnight(from); end = localMidnight(shiftDate(to, 1));
  } else {
    key = (period ?? "last_30_days") as PeriodKey;
    if (!["today", "this_week", "this_month", "last_7_days", "last_30_days"].includes(key)) invalid();
    const offset = key === "today" || key === "this_month" ? 0 : key === "this_week" ? -((weekday(today) + 6) % 7) : key === "last_7_days" ? -6 : key === "last_30_days" ? -29 : 0;
    start = localMidnight(key === "this_month" ? dateText(now.year, now.month, 1) : shiftDate(today, offset));
  }
  const duration = end.getTime() - start.getTime();
  let previousEnd: Date;
  if (key === "today") previousEnd = new Date(localMidnight(shiftDate(today, -1)).getTime() + duration);
  else if (key === "this_week") previousEnd = new Date(localMidnight(shiftDate(today, -7)).getTime() + duration);
  else if (key === "this_month") {
    const priorMonthEnd = new Date(Date.UTC(now.year, now.month - 1, 0)).getUTCDate();
    previousEnd = localInstant(now.year, now.month - 1, Math.min(now.day, priorMonthEnd), now.hour, now.minute, now.second, now.ms);
  } else previousEnd = new Date(start);
  const previousStart = new Date(previousEnd.getTime() - duration);
  return { key, timezone: REPORTING_TIMEZONE, from: start.toISOString(), to: end.toISOString(), complete: key === "custom" && end.getTime() <= asOf.getTime(), comparison: { from: previousStart.toISOString(), to: previousEnd.toISOString() } };
}

function localParts(d: Date) { const parts = new Intl.DateTimeFormat("en-CA", { timeZone: REPORTING_TIMEZONE, year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23" }).formatToParts(d); const n=(k:string)=>Number(parts.find(p=>p.type===k)?.value); return { year:n("year"),month:n("month"),day:n("day"),hour:n("hour"),minute:n("minute"),second:n("second"),ms:d.getUTCMilliseconds() }; }
function localInstant(y:number,m:number,d:number,h:number,min:number,s:number,ms:number) { const guess=Date.UTC(y,m-1,d,h,min,s,ms); const p=localParts(new Date(guess)); return new Date(guess-(Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second,p.ms)-guess)); }
function localMidnight(value:string) { const [y,m,d]=value.split("-").map(Number); return localInstant(y!,m!,d!,0,0,0,0); }
function parseDate(value:string) { const [y,m,d]=value.split("-").map(Number); return Date.UTC(y!,m!-1,d!); }
function validDate(value:string) { return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(parseDate(value)) && new Date(parseDate(value)).toISOString().slice(0,10)===value; }
function shiftDate(value:string, days:number) { const d=new Date(parseDate(value)+days*DAY); return dateText(d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate()); }
function weekday(value:string) { return new Date(parseDate(value)).getUTCDay(); }
function dateText(y:number,m:number,d:number) { return `${y}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`; }
function invalid(): never { throw new UnprocessableEntityException({ code:"VALIDATION_FAILED", message:"Invalid analytics reporting period." }); }
