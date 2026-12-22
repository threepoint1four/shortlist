// Dates on their way to your own calendar: what each is called there, and the link that fills in Google Calendar.
import { addDays, stamp } from "./dates.ts";
import { EVENT_TYPES, type EventType } from "./model.ts";

export interface CalendarDate { id: string; type: EventType | "task"; label: string; title: string; organization: string; date: string; time: string | null; timezone: string | null; confirmed: boolean; url: string | null }

/** Targets, follow-ups, and tasks are your own plans, so there's nobody to confirm them. */
export const unsure = (d: CalendarDate) => !d.confirmed && !["target", "follow_up", "task"].includes(d.type);
export const calendarTitle = (d: CalendarDate) => `${d.type === "task" ? d.label : EVENT_TYPES[d.type]}: ${[d.title, d.organization].filter(Boolean).join(", ")}${unsure(d) ? " (not confirmed)" : ""}`.replace(/\s+/g, " ");
export const calendarNotes = (d: CalendarDate) => [d.type !== "task" && d.label, unsure(d) && "This date isn't confirmed. Check the posting.", d.url].filter(Boolean).join("\n");
/** Minutes a date with a time takes up. */
export const lasts = (d: CalendarDate) => (d.type === "interview" ? 60 : 30);
/** A whole day ends when the next one starts. A time is written as a moment, so it's right in every time zone. */
export function calendarSpan(d: CalendarDate, zone = "UTC"): [string, string] {
  if (!d.time) return [d.date.replace(/-/g, ""), addDays(d.date, 1).replace(/-/g, "")];
  return [stamp(d.date, d.time, d.timezone ?? zone), stamp(d.date, d.time, d.timezone ?? zone, lasts(d))];
}
/** Opens Google Calendar with the event filled in. Nothing is added until you save it there. */
export const googleLink = (d: CalendarDate) => `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: "TEMPLATE", text: calendarTitle(d), dates: calendarSpan(d).join("/"), details: calendarNotes(d) })}`;
