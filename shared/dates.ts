// Calendar-day helpers. Dates are plain YYYY-MM-DD strings, so no time zone is ever implied.
const ms = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const daysBetween = (from: string, to: string) => Math.round((ms(to) - ms(from)) / 86400000);
export const addDays = (d: string, n: number) => new Date(ms(d) + n * 86400000).toISOString().slice(0, 10);
export const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(ms(s)) && new Date(ms(s)).toISOString().slice(0, 10) === s;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const weekday = (d: string) => new Date(ms(d)).getUTCDay();

export function formatDate(d: string, today: string, precision = "day"): string {
  const y = d.slice(0, 4), m = MONTHS[+d.slice(5, 7) - 1];
  if (precision === "month") return `${m} ${y}`;
  return `${m} ${+d.slice(8, 10)}${y === today.slice(0, 4) ? "" : `, ${y}`}`;
}
/** "Today", "Tomorrow", "Fri", then a calendar date. */
export function relativeDate(d: string, today: string, precision = "day"): string {
  if (precision === "month") return formatDate(d, today, precision);
  const n = daysBetween(today, d);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  if (n > 1 && n < 7) return DAYS[weekday(d)]!;
  return formatDate(d, today);
}
export function todayIn(tz: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function formatTime(t: string): string {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}
