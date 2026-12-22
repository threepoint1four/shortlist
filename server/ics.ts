// Your upcoming dates as a calendar file (RFC 5545), which Apple Calendar, Google Calendar, and Outlook all open.
import { DateTime } from "luxon";
import { today, type Ctx } from "./context.ts";
import { one } from "./db.ts";
import { calendar } from "./opps.ts";
import { getSettings } from "./settings.ts";
import { calendarNotes, calendarSpan, calendarTitle, lasts, unsure, type CalendarDate } from "../shared/calendar.ts";
import { moment } from "../shared/dates.ts";

const DAY = 1440, MORNING = 540; // minutes
/** Minutes before the start that each kind of date rings. A whole day starts at midnight, so its alerts are moved to 9 a.m. */
function alerts(d: CalendarDate): number[] {
  if (["deadline", "recommendation", "assessment"].includes(d.type)) return d.time ? [3 * DAY, DAY] : [3 * DAY - MORNING, DAY - MORNING];
  if (["interview", "meeting"].includes(d.type)) return d.time ? [DAY, 60] : [DAY - MORNING];
  if (d.type === "task") return [DAY - MORNING];
  return [d.time ? 0 : -MORNING];
}
function trigger(before: number): string {
  const n = Math.abs(before), d = Math.floor(n / DAY), h = Math.floor((n % DAY) / 60), m = n % 60;
  return n ? `${before > 0 ? "-" : ""}P${d ? `${d}D` : ""}${h || m ? `T${h ? `${h}H` : ""}${m ? `${m}M` : ""}` : ""}` : "PT0S";
}
const text = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "").replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
const utf8 = new TextEncoder();
/** Lines can be 75 bytes long at most. Longer ones carry on after a line break and a space. */
function fold(line: string): string {
  let out = "", n = 0;
  for (const c of line) { const size = utf8.encode(c).length; if (n + size > 75) { out += "\r\n "; n = 1; } out += c; n += size; }
  return out;
}

const wall = (t: number, zone: string) => DateTime.fromMillis(t, { zone }).toFormat("yyyyMMdd'T'HHmmss");
/** A zone's clock changes around these moments, spelled out for an app that doesn't know the zone by name. */
function clocks(zone: string, first: number, last: number): string[] {
  const MINUTE = 60_000, WEEK = 7 * DAY * MINUTE, at = (t: number) => DateTime.fromMillis(t, { zone }), begin = first - 53 * WEEK, changes: [number, number][] = [[begin, at(begin).offset]];
  for (let t = begin; t < last; t += WEEK) if (at(t).offset !== at(t + WEEK).offset) {
    let [a, b] = [t, t + WEEK];
    while (b - a > MINUTE) { const m = a + Math.floor((b - a) / 2 / MINUTE) * MINUTE; if (at(m).offset === at(a).offset) a = m; else b = m; }
    changes.push([b, at(a).offset]);
  }
  const hours = (m: number) => `${m < 0 ? "-" : "+"}${String(Math.floor(Math.abs(m) / 60)).padStart(2, "0")}${String(Math.abs(m) % 60).padStart(2, "0")}`;
  const rule = ([t, was]: [number, number]) => { const kind = at(t).isInDST ? "DAYLIGHT" : "STANDARD"; return [`BEGIN:${kind}`, `DTSTART:${wall(t + was * MINUTE, "UTC")}`, `TZOFFSETFROM:${hours(was)}`, `TZOFFSETTO:${hours(at(t).offset)}`, `END:${kind}`]; };
  return ["BEGIN:VTIMEZONE", `TZID:${zone}`, ...changes.filter(([t], i) => t <= last && !(changes[i + 1] && changes[i + 1]![0] <= first)).flatMap(rule), "END:VTIMEZONE"];
}

/** Every date still ahead, or one by its id. Null when there's nothing to put in the file. */
export function ics(ctx: Ctx, id?: string): string | null {
  const zone = getSettings(ctx.db).timezone, now = ctx.now().getTime(), dates = calendar(ctx, today(ctx), "9999-12-31").filter((d) => !d.settled && d.precision !== "month" && (!id || d.id === id));
  if (!dates.length) return null;
  const begins = (d: CalendarDate) => moment(d.date, d.time ?? "00:00", d.timezone ?? zone), ends = (d: CalendarDate) => begins(d) + lasts(d) * 60_000;
  const event = (d: (typeof dates)[number]) => {
    // A time is written in its own zone. As a moment in GMT, Apple's calendar would show it in GMT as well.
    const own = d.timezone ?? zone, at = begins(d), [start, end] = d.time ? [wall(at, own), wall(ends(d), own)] : calendarSpan(d), kind = d.time ? `;TZID=${own}` : ";VALUE=DATE", title = calendarTitle(d), notes = calendarNotes(d);
    // The same id every time, and a number that grows with each change, so adding a date again updates the one you have.
    const changed = Date.parse(one(ctx.db, "SELECT updated_at FROM opportunities WHERE id=?", d.opportunityId)!.updated_at), sequence = Math.max(0, Math.floor((changed - Date.UTC(2026, 0, 1)) / 1000));
    return ["BEGIN:VEVENT", `UID:${d.id}@shortlist`, `DTSTAMP:${new Date(now).toISOString().replace(/[-:]|\.\d+/g, "")}`, `SEQUENCE:${sequence}`, `DTSTART${kind}:${start}`, `DTEND${kind}:${end}`, `SUMMARY:${text(title)}`,
      ...(notes ? [`DESCRIPTION:${text(notes)}`] : []), `STATUS:${unsure(d) ? "TENTATIVE" : "CONFIRMED"}`, `TRANSP:${d.time && ["interview", "meeting", "assessment"].includes(d.type) ? "OPAQUE" : "TRANSPARENT"}`,
      ...alerts(d).filter((n) => at - n * 60_000 > now).flatMap((n) => ["BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${text(title)}`, `TRIGGER:${trigger(n)}`, "END:VALARM"]), "END:VEVENT"];
  };
  const timed = dates.filter((d) => d.time), zones = [...new Set(timed.map((d) => d.timezone ?? zone))].map((z) => { const there = timed.filter((d) => (d.timezone ?? zone) === z); return clocks(z, Math.min(...there.map(begins)), Math.max(...there.map(ends))); });
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Shortlist//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", ...zones.flat(), ...dates.flatMap(event), "END:VCALENDAR"].map((l) => `${fold(l)}\r\n`).join("");
}
