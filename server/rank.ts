import { STATUSES, eventMatters, groupOf, type EventType, type NextAction, type NextDate, type OppItem, type Status } from "../shared/model.ts";
import { daysBetween, lastDay } from "../shared/dates.ts";
import type { Row } from "./db.ts";
import type { Quiet } from "./quiet.ts";

export const isSubmitted = (s: Status) => ["waiting", "next", "closed"].includes(groupOf(s));

const FALLBACK: Partial<Record<Status, string>> = {
  applying: "Finish and submit it", applied: "Wait for a reply", awaiting: "Wait for the decision",
  assessment: "Complete the assessment", interview: "Prepare for the interview", meeting: "Prepare for the meeting", offer: "Respond to the offer",
};

/** For something you haven't started, the next step depends on whether you can apply yet. */
const notStarted = (o: Row) => (o.availability === "upcoming" ? "Wait for it to open" : o.availability === "closed" ? "Closed" : o.availability === "unknown" ? "Check if it's open" : "Apply");

export interface Computed { next: NextAction; nextDate: NextDate | null; progress: { done: number; total: number }; score: number; actionable: boolean }

export function compute(o: Row, tasks: Row[], events: Row[], today: string, quiet: Quiet | null = null): Computed {
  const status = o.status as Status, group = groupOf(status), who = o.professor || o.organization;
  const open = tasks.filter((t) => !t.done_at && !(t.snoozed_until && t.snoozed_until > today));
  // A day you picked for yourself gives way to a later one, such as the next month's application window.
  const live = events.filter((e) => !e.done_at && eventMatters(e.type, status) && !(e.type === "target" && e.date < today && events.some((x) => x.type === "target" && !x.done_at && x.date >= today)));
  const progress = { done: tasks.length - tasks.filter((t) => !t.done_at).length, total: tasks.length };
  if (group === "closed") return { next: { text: STATUSES[status].label, taskId: null, eventId: null }, nextDate: null, progress, score: 0, actionable: false };

  type Cand = { date: string; time: string | null; type: NextDate["type"]; precision: NextDate["precision"]; confirmed: boolean; ref: Row };
  const cands: Cand[] = [
    ...live.map((e) => ({ date: e.date, time: e.time, type: e.type, precision: e.precision, confirmed: !!e.confirmed, ref: e })),
    ...open.filter((t) => t.due).map((t) => ({ date: t.due, time: null, type: "task" as const, precision: "day" as const, confirmed: true, ref: t })),
  ].filter((c) => c.type !== "opening" || c.date >= today);
  cands.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "24").localeCompare(b.time ?? "24"));
  // Long-missed dates shouldn't outrank what is still ahead.
  const pick = cands.find((c) => daysBetween(today, c.date) >= -21) ?? cands.at(-1) ?? null;
  const nextDate: NextDate | null = pick && { date: pick.date, time: pick.time, type: pick.type, precision: pick.precision, confirmed: pick.confirmed, overdue: pick.precision !== "month" && pick.date < today };

  // The deadline still ahead, whatever else comes before it.
  const due = live.filter((e) => e.type === "deadline" && lastDay(e.date, e.precision) >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
  const rank = (t: Row) => (t.due ?? "9999") + (t.depends_on_other ? "0" : "1");
  const task = [...open].sort((a, b) => rank(a).localeCompare(rank(b)))[0];
  const follow = live.find((e) => e.type === "follow_up" && e.date <= today);
  const round = live.filter((e) => ["assessment", "interview", "meeting"].includes(e.type)).sort((a, b) => a.date.localeCompare(b.date))[0];
  // A personal target with a note, such as "Email the lab about summer", is the next step once it's close.
  const goal = live.find((e) => e.type === "target" && e.note && daysBetween(today, e.date) <= 7);
  let next: NextAction, trigger = true;
  if (round && round.date < today && round.type !== "assessment") next = { text: `Log how the ${round.type} went`, taskId: null, eventId: round.id };
  else if (follow && !(task?.due && task.due < follow.date)) next = { text: follow.note || `Follow up with ${who || "them"}`, taskId: null, eventId: follow.id };
  else if (round && daysBetween(today, round.date) <= 7 && !(task?.due && task.due <= round.date))
    next = { text: round.type === "assessment" ? "Complete the assessment" : `Prepare for the ${round.type}`, taskId: null, eventId: round.id };
  else if (goal && !(task?.due && task.due <= goal.date)) next = { text: goal.note.replace(/^suggested date to (\w)/i, (_: string, c: string) => c.toUpperCase()), taskId: null, eventId: goal.id };
  else if (task) next = { text: task.title, taskId: task.id, eventId: null };
  else if (quiet) next = { text: `Follow up with ${who || "them"}`, taskId: null, eventId: null, nudge: { why: quiet.why, since: quiet.since } };
  else {
    const opening = live.find((e) => e.type === "opening" && e.date <= today);
    const text = status === "drafting" ? `Finish the email to ${who || "the lab"}` : status === "contacted" ? `Wait for a reply from ${who || "them"}`
      : opening && !isSubmitted(status) && o.availability === "upcoming" ? "Should be open now. Take a look" : FALLBACK[status] ?? (["saved", "shortlisted"].includes(group) ? notStarted(o) : "Review it");
    next = { text, taskId: null, eventId: null };
    trigger = group === "next" || group === "preparing" || (["shortlisted", "saved"].includes(group) && o.availability !== "closed" && !!due && daysBetween(today, due.date) <= 21 && (group === "shortlisted" || o.priority === "starred")) || (group === "shortlisted" && !!opening);
  }

  let score = 0;
  if (nextDate && nextDate.precision !== "month") {
    const d = daysBetween(today, nextDate.date);
    score += d < 0 ? Math.max(100 + d, 60) : d === 0 ? 95 : d <= 1 ? 88 : d <= 3 ? 74 : d <= 7 ? 55 : d <= 14 ? 36 : d <= 30 ? 18 : 6;
    const remaining = progress.total - progress.done;
    if (d <= 14 && group !== "waiting") score += Math.min(remaining * 3, 12);
    if (task?.depends_on_other && d <= 28) score += 22; // other people need lead time
  } else if (task?.depends_on_other) score += 15;
  if (follow || next.nudge) score += 15;
  score += o.priority === "starred" ? 20 : o.priority === "low" ? -25 : 0;
  score += { next: 24, preparing: 12, shortlisted: 6, waiting: 0, saved: -10, closed: 0 }[group];
  const waitingQuietly = group === "waiting" && !follow && !task && !next.nudge;
  return { next, nextDate, progress, score, actionable: trigger && !waitingQuietly };
}

/** Next up: the most pressing concrete actions, shown in date order. Snoozed, archived, and closed items never appear. Between one and three nudges show, if there are any. */
export function nextUp(items: (OppItem & { actionable: boolean })[], today: string, limit = 5) {
  const all = items.filter((i) => i.actionable && !i.archivedAt && !(i.snoozedUntil && i.snoozedUntil > today) && i.score >= 5).sort((a, b) => b.score - a.score);
  const nudges = all.filter((i) => i.next.nudge).slice(0, 3), top = all.filter((i) => !i.next.nudge || nudges.includes(i)).slice(0, limit);
  if (nudges[0] && !top.some((i) => i.next.nudge)) top.splice(-1, 1, nudges[0]); // dates always outrank a nudge, so one keeps a place
  return top.sort((a, b) => (a.nextDate?.date ?? "9999").localeCompare(b.nextDate?.date ?? "9999") || b.score - a.score);
}
