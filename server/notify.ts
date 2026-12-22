import { EVENT_TYPES, type EventType, type Status } from "../shared/model.ts";
import { daysBetween, formatTime, relativeDate } from "../shared/dates.ts";
import { iso, today, type Ctx } from "./context.ts";
import { all, insert, newId, one, run } from "./db.ts";
import { TOO_EARLY, WAITING, backFor, yearByDate } from "./later.ts";
import { eventMatters } from "./rank.ts";
import { getSettings } from "./settings.ts";

export interface Notice { key: string; kind: "reminder" | "suggestion" | "matches" | "change" | "sync"; title: string; body?: string; link?: string; opportunityId?: string; subjectId?: string }
/** The same key never produces a second alert, however many times a job runs. */
export function notify(ctx: Ctx, n: Notice) {
  if (one(ctx.db, "SELECT 1 FROM notifications WHERE dedupe_key=?", n.key)) return;
  insert(ctx.db, "notifications", { id: newId(), dedupe_key: n.key, kind: n.kind, title: n.title, body: n.body ?? "", link: n.link ?? "", opportunity_id: n.opportunityId ?? null, subject_id: n.subjectId ?? null, created_at: iso(ctx) });
}

const lead = (type: EventType, when: string) => ({
  deadline: `Application due ${when}`, recommendation: `Recommendation due ${when}`, assessment: `Assessment due ${when}`, interview: `Interview ${when}`, meeting: `Meeting ${when}`,
  follow_up: `Follow up ${when}`, target: `Your target date is ${when}`, opening: `Opens ${when}`, decision: `Decision expected ${when}`,
}[type]);

const YEAR_NAME: Record<string, string> = { sophomore: "a sophomore", junior: "a junior", senior: "a senior" };
/** Roles you were too early for, once their year comes, and a nudge to keep your class year right. */
function yearArrives(ctx: Ctx) {
  const { db } = ctx, day = today(ctx), p = getSettings(db).profile, now = yearByDate(p, day), roles = (n: number) => `${n} roles`;
  if (now && now !== p.year && YEAR_NAME[now] && +day.slice(5, 7) >= 8) notify(ctx, { key: `year:${now}:${day.slice(0, 4)}`, kind: "change", title: `Are you ${YEAR_NAME[now]} now?`, body: "Your graduation date says so. Update your class year so Discover shows the right roles.", link: "/settings/profile" });
  for (const o of all(db, `SELECT season, e.date, COUNT(*) n, MIN(title) title, MIN(opportunities.id) id FROM opportunities JOIN events e ON e.opportunity_id=opportunities.id AND e.source='later' AND e.done_at IS NULL WHERE ${WAITING} AND e.date<=? AND (snoozed_until IS NULL OR snoozed_until<=?) GROUP BY season, e.date`, day, day))
    notify(ctx, { key: `fits:${o.season}:${o.date}`, kind: "change", title: o.n > 1 ? `${roles(o.n)} you were waiting for should fit you now` : `${o.title} should fit you now`, body: `Look for the ${o.season} ${o.n > 1 ? "postings" : "posting"}.`, ...(o.n > 1 ? { link: "/opportunities" } : { opportunityId: o.id }) });
  for (const r of all(db, `SELECT fits, COUNT(DISTINCT org_key||'|'||role_key) n FROM discoveries WHERE ${TOO_EARLY} GROUP BY fits`)) if (backFor(r.fits) <= day) notify(ctx, { key: `early:${r.fits}`, kind: "matches", title: `${r.n === 1 ? "A role" : roles(r.n)} you were too early for should fit you now`, body: `Look for the ${r.fits} ${r.n === 1 ? "posting" : "postings"}.`, link: "/discover?view=early" });
}

export function runReminders(ctx: Ctx) {
  const { db } = ctx, day = today(ctx), days = getSettings(db).reminderDays;
  yearArrives(ctx);
  if (!days.length) return;
  const max = Math.max(...days);
  const offer = (id: string, date: string, onlyClose: boolean) => {
    const left = daysBetween(day, date);
    if (left < 0 || left > max) return null;
    const step = [...days].sort((a, b) => a - b).find((d) => left <= d)!; // the tightest window that applies, so catching up sends one alert
    return onlyClose && step > 1 ? null : `reminder:${id}:${date}:${step}`;
  };
  db.transaction(() => {
    const active = "o.archived_at IS NULL AND (o.snoozed_until IS NULL OR o.snoozed_until<=?)";
    for (const e of all(db, `SELECT e.*, o.title, o.organization, o.status FROM events e JOIN opportunities o ON o.id=e.opportunity_id WHERE e.done_at IS NULL AND e.source<>'later' AND e.precision<>'month' AND e.date>=? AND ${active}`, day, day)) {
      if (!eventMatters(e.type, e.status as Status)) continue;
      const key = offer(e.id, e.date, ["follow_up", "opening", "decision", "target"].includes(e.type));
      if (!key) continue;
      const when = relativeDate(e.date, day).toLowerCase().replace(/^(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/, (m) => m[0]!.toUpperCase() + m.slice(1));
      notify(ctx, { key, kind: "reminder", title: e.title, body: `${lead(e.type, when)}${e.time ? ` at ${formatTime(e.time)}` : ""}${e.confirmed || !["deadline", "opening"].includes(e.type) ? "" : ". This date isn't confirmed"}`, opportunityId: e.opportunity_id, subjectId: e.id });
    }
    for (const t of all(db, `SELECT t.*, o.title otitle FROM tasks t JOIN opportunities o ON o.id=t.opportunity_id WHERE t.done_at IS NULL AND t.due>=? AND (t.snoozed_until IS NULL OR t.snoozed_until<=?) AND ${active}`, day, day, day)) {
      const key = offer(t.id, t.due, !t.depends_on_other);
      if (key) notify(ctx, { key, kind: "reminder", title: t.title, body: `Due ${relativeDate(t.due, day).toLowerCase()} for ${t.otitle}`, opportunityId: t.opportunity_id, subjectId: t.id });
    }
  })();
}
/** Reminders for finished, submitted, or archived work clear themselves. An older reminder gives way to the newer one. */
export function listNotifications(ctx: Ctx) {
  const { db } = ctx, day = today(ctx);
  run(db, `UPDATE notifications SET dismissed_at=? WHERE kind='reminder' AND dismissed_at IS NULL AND (
    EXISTS (SELECT 1 FROM tasks t WHERE t.id=subject_id AND t.done_at IS NOT NULL) OR EXISTS (SELECT 1 FROM events e WHERE e.id=subject_id AND e.done_at IS NOT NULL)
    OR (NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=subject_id) AND NOT EXISTS (SELECT 1 FROM events e WHERE e.id=subject_id))
    OR EXISTS (SELECT 1 FROM opportunities o WHERE o.id=opportunity_id AND (o.archived_at IS NOT NULL OR o.status IN ('accepted','confirmed','declined','rejected','withdrawn','skipped','completed')))
    OR EXISTS (SELECT 1 FROM opportunities o JOIN events e ON e.id=subject_id WHERE o.id=notifications.opportunity_id AND e.type IN ('opening','deadline','target') AND o.status IN ('applied','contacted','awaiting','assessment','interview','meeting','offer'))
    OR EXISTS (SELECT 1 FROM notifications n WHERE n.subject_id=notifications.subject_id AND n.created_at>notifications.created_at))`, iso(ctx));
  run(db, "UPDATE notifications SET dismissed_at=? WHERE dismissed_at IS NULL AND dedupe_key LIKE 'year:'||?||':%'", iso(ctx), getSettings(db).profile.year); // you've updated it
  run(db, "UPDATE notifications SET dismissed_at=? WHERE kind='suggestion' AND dismissed_at IS NULL AND EXISTS (SELECT 1 FROM suggestions s WHERE s.id=subject_id AND s.state<>'pending')", iso(ctx));
  const rows = all(db, "SELECT id,kind,title,body,link,opportunity_id opportunityId,created_at createdAt,read_at readAt FROM notifications WHERE dismissed_at IS NULL AND (snoozed_until IS NULL OR snoozed_until<=?) ORDER BY created_at DESC LIMIT 100", day);
  return { items: rows, unread: rows.filter((r) => !r.readAt).length };
}
export const eventLabel = (t: string) => (t === "task" ? "Task" : EVENT_TYPES[t as EventType]);
