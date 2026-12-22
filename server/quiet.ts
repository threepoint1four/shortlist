// When an application you sent has been quiet for long enough to ask about it.
import { groupOf, type Settings, type Status } from "../shared/model.ts";
import { addDays, daysBetween, formatDate, lastDay, todayIn } from "../shared/dates.ts";
import type { Row } from "./db.ts";
import { seasonPast } from "./normalize.ts";

export interface Quiet { /** The last sign of life. */ since: string; why: string }
/** When you last logged hearing from them, and when it was given the status it has now. */
export interface Talk { contact?: string | null; marked?: string | null }

/** Marks an application you said needs no follow-up. */
export const NOT_NEEDED = "no_nudge";
const ROUNDS = ["assessment", "interview", "meeting"], TWO_MONTHS = 56, THREE_MONTHS = 91, TRIES = 2;
/** Days to wait. Programs answer everyone at once, so they get twice as long. Someone you emailed gets about half. */
const patience = (type: string, weeks: number) => 7 * (type === "program" ? weeks * 2 : type === "outreach" ? Math.ceil(weeks / 2) : weeks);
const last = (e: Row) => lastDay(e.date, e.precision);
const newest = <T extends { date: string }>(list: T[]) => list.reduce<T | null>((a, b) => (a && a.date > b.date ? a : b), null);

/** Says why it's time to follow up, or nothing. It asks twice at most, and gives up two months after it first could have. */
export function quietOf(o: Row, tasks: Row[], events: Row[], talk: Talk, s: Settings, day: string): Quiet | null {
  if (!s.followUpWeeks || groupOf(o.status as Status) !== "waiting" || o.priority === "low" || seasonPast(o.season, day)) return null;
  const open = events.filter((e) => !e.done_at), done = events.filter((e) => e.done_at), local = (at: string) => todayIn(s.timezone, new Date(at)), on = (d: string) => formatDate(d, day);
  if (open.some((e) => e.type === "follow_up")) return null; // you've already picked a day
  const since = talk.marked ?? o.created_at, marked = local(since), sent: string = o.applied_on ?? marked, wrote = o.type === "outreach" || o.status === "contacted";

  // The wait counts from the latest of these. When two fall on one day, the later one listed says more.
  const signs = [{ date: sent, why: `No reply since you ${wrote && !o.applied_unknown ? "wrote" : o.applied_on ? "applied" : "logged it"} on ${on(sent)}` }];
  if (o.status === "awaiting") signs.push({ date: marked, why: `Awaiting a decision since ${on(marked)}` });
  for (const t of tasks) if (t.done_at && t.created_at > since) signs.push({ date: local(t.done_at), why: `No news since you finished a task on ${on(local(t.done_at))}` });
  if (talk.contact) signs.push({ date: local(talk.contact), why: `No news since your note on ${on(local(talk.contact))}` });
  for (const e of done) if (ROUNDS.includes(e.type)) { const date = e.date <= day ? e.date : local(e.done_at); signs.push({ date, why: `No news since the ${e.type} on ${on(date)}` }); }
  let from = newest(signs)!;
  const asked = done.filter((e) => e.type === "follow_up" && e.source !== NOT_NEEDED).map((e) => local(e.done_at)), off = done.filter((e) => e.source === NOT_NEEDED).map((e) => local(e.done_at)).sort().at(-1);
  if (off && off >= [from.date, ...asked].sort().at(-1)!) return null; // you said so, and nothing has happened since

  // Nobody reads applications before the deadline. One that's months away, or on a job that hires as it goes, says nothing about that.
  const due = newest(events.filter((e) => e.type === "deadline").map((e) => ({ e, date: last(e) })));
  if (due && !wrote && due.date > from.date && (o.type === "program" || (o.availability !== "rolling" && daysBetween(sent, due.date) <= THREE_MONTHS)))
    from = { date: due.date, why: `No news since the deadline${due.e.precision === "month" ? ` in ${formatDate(due.e.date, day, "month")}` : `, ${on(due.date)}`}${due.e.confirmed ? "" : " (not confirmed)"}` };
  const tries = asked.filter((d) => d >= from.date).sort();
  if (tries.length >= TRIES) return null;
  if (tries.length) from = { date: tries.at(-1)!, why: `No reply since you followed up on ${on(tries.at(-1)!)}` };

  let ask = addDays(from.date, patience(o.type, s.followUpWeeks));
  const decision = newest(open.filter((e) => e.type === "decision").map((e) => ({ e, date: last(e) })));
  if (decision && decision.date >= from.date) { // they told you when to expect an answer
    from = { date: decision.date, why: `The decision was expected ${decision.e.precision === "month" ? `in ${formatDate(decision.e.date, day, "month")}` : on(decision.date)}` };
    ask = addDays(decision.date, 7);
  } else if (open.some((e) => ROUNDS.includes(e.type))) return null; // there's already something on the way
  const late = daysBetween(ask, day);
  return late >= 0 && late <= TWO_MONTHS ? { since: from.date, why: from.why } : null;
}
