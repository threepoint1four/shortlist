import { EVENT_TYPES, eventMatters, type EventType, type Status } from "../shared/model.ts";
import { addDays, daysBetween, formatTime, relativeDate } from "../shared/dates.ts";
import { iso, today, type Ctx } from "./context.ts";
import { all, insert, newId, one, run } from "./db.ts";
import { TOO_EARLY, WAITING, backFor, yearByDate } from "./later.ts";
import { WAITING_NOW, loadItems } from "./opps.ts";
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

/** Three names, then how many more. */
export const few = (names: string[]) => names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ").replace(/, ([^,]*)$/, " and $1");
/** Says which sources couldn't be read: once when it's several, and not at all once they work again. `only` is the one source that was tried by itself. */
export function sourcesDown(ctx: Ctx, failed: string[], tried: number, only?: string) {
  const day = today(ctx), about = (what: string, title: string, body: string): Notice => ({ key: `source:${what}:${day}`, kind: "sync", title, body, link: "/settings/sources" }), safe = "Your saved items aren't affected.";
  const told = failed.length < 3 ? failed.map((x) => about(x, `${x} couldn't be checked`, `${safe} It will be tried again tomorrow.`))
    : failed.length === tried ? [about("every", "New listings couldn't be checked", `Nothing could be reached, so the internet may have been out. ${safe} It will be tried again.`)]
    : [about(failed.join(", "), `${failed.length} sources couldn't be checked`, `${few(failed)}. ${safe} They will be tried again tomorrow.`)];
  for (const n of all(ctx.db, "SELECT id, dedupe_key k FROM notifications WHERE dedupe_key LIKE 'source:%' AND dismissed_at IS NULL")) if (!told.some((t) => t.key === n.k) && (!only || n.k === `source:${only}:${n.k.slice(-10)}`)) run(ctx.db, "UPDATE notifications SET dismissed_at=? WHERE id=?", iso(ctx), n.id);
  for (const n of told) notify(ctx, n);
}

/** Every application it's time to follow up on. The key changes once something is heard, so the next silence rings again. */
const quietNow = (ctx: Ctx) => loadItems(ctx, `archived_at IS NULL AND ${WAITING_NOW} AND (snoozed_until IS NULL OR snoozed_until<=?)`, [today(ctx)]).filter((i) => i.next.nudge).map((i) => ({ ...i, key: `quiet:${i.id}:${i.next.nudge!.since}` }));
/** Applications sent on the same evening come due together, so more than two ring as one. */
function wentQuiet(ctx: Ctx) {
  const { db } = ctx, fresh = quietNow(ctx).filter((i) => !one(db, "SELECT 1 FROM notifications WHERE dedupe_key=?", i.key));
  if (fresh.length <= 2) { for (const i of fresh) notify(ctx, { key: i.key, kind: "reminder", title: i.title, body: `${i.next.text}. ${i.next.nudge!.why}`, opportunityId: i.id }); return; }
  const group = `quiets:${fresh[0]!.key}`, names = [...new Set(fresh.map((i) => i.organization || i.title))];
  notify(ctx, { key: group, kind: "reminder", title: `${fresh.length} applications have gone quiet`, body: `${few(names)}. A short follow-up might help.`, link: "/applications" });
  for (const i of fresh) notify(ctx, { key: i.key, kind: "reminder", title: i.title, opportunityId: i.id, subjectId: group });
  run(db, "UPDATE notifications SET dismissed_at=? WHERE subject_id=?", iso(ctx), group); // part of the one above
}

const MISSED = 14; // days a follow-up you set can still ring, if Shortlist wasn't open on the day
export function runReminders(ctx: Ctx) {
  const { db } = ctx, day = today(ctx), days = getSettings(db).reminderDays;
  yearArrives(ctx);
  wentQuiet(ctx);
  if (!days.length) return;
  const max = Math.max(...days);
  const offer = (id: string, date: string, onlyClose: boolean) => {
    const left = Math.max(daysBetween(day, date), 0); // only a missed follow-up can be in the past
    if (left > max) return null;
    const step = [...days].sort((a, b) => a - b).find((d) => left <= d)!; // the tightest window that applies, so catching up sends one alert
    return onlyClose && step > 1 ? null : `reminder:${id}:${date}:${step}`;
  };
  db.transaction(() => {
    const active = "o.archived_at IS NULL AND (o.snoozed_until IS NULL OR o.snoozed_until<=?)";
    for (const e of all(db, `SELECT e.*, o.title, o.organization, o.status FROM events e JOIN opportunities o ON o.id=e.opportunity_id WHERE e.done_at IS NULL AND e.source<>'later' AND e.precision<>'month' AND (e.date>=? OR (e.type='follow_up' AND e.date>=?)) AND ${active}`, day, addDays(day, -MISSED), day)) {
      if (!eventMatters(e.type, e.status as Status)) continue;
      const key = offer(e.id, e.date, ["follow_up", "opening", "decision", "target"].includes(e.type));
      if (!key) continue;
      const when = relativeDate(e.date, day).toLowerCase().replace(/^(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/, (m) => m[0]!.toUpperCase() + m.slice(1));
      notify(ctx, { key, kind: "reminder", title: e.title, body: `${e.date < day ? `You planned to follow up ${when === "yesterday" ? when : `on ${when}`}` : lead(e.type, when)}${e.time ? ` at ${formatTime(e.time)}` : ""}${e.confirmed || !["deadline", "opening"].includes(e.type) ? "" : ". This date isn't confirmed"}`, opportunityId: e.opportunity_id, subjectId: e.id });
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
  run(db, `UPDATE notifications SET dismissed_at=? WHERE kind='reminder' AND dedupe_key NOT LIKE 'quiet%' AND dismissed_at IS NULL AND (
    EXISTS (SELECT 1 FROM tasks t WHERE t.id=subject_id AND t.done_at IS NOT NULL) OR EXISTS (SELECT 1 FROM events e WHERE e.id=subject_id AND e.done_at IS NOT NULL)
    OR (NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=subject_id) AND NOT EXISTS (SELECT 1 FROM events e WHERE e.id=subject_id))
    OR EXISTS (SELECT 1 FROM opportunities o WHERE o.id=opportunity_id AND (o.archived_at IS NOT NULL OR o.status IN ('accepted','confirmed','declined','rejected','withdrawn','skipped','completed')))
    OR EXISTS (SELECT 1 FROM opportunities o JOIN events e ON e.id=subject_id WHERE o.id=notifications.opportunity_id AND e.type IN ('opening','deadline','target') AND o.status IN ('applied','contacted','awaiting','assessment','interview','meeting','offer'))
    OR EXISTS (SELECT 1 FROM notifications n WHERE n.subject_id=notifications.subject_id AND n.created_at>notifications.created_at))`, iso(ctx));
  const open = all(db, "SELECT id, dedupe_key FROM notifications WHERE dismissed_at IS NULL AND dedupe_key LIKE 'quiet%'");
  if (open.length) { // cleared once none of the applications it covers is still quiet
    const now = new Set(quietNow(ctx).map((i) => i.key));
    for (const n of open) if (![n, ...all(db, "SELECT dedupe_key FROM notifications WHERE subject_id=?", n.dedupe_key)].some((x) => now.has(x.dedupe_key))) run(db, "UPDATE notifications SET dismissed_at=? WHERE id=?", iso(ctx), n.id);
  }
  run(db, "UPDATE notifications SET dismissed_at=? WHERE dismissed_at IS NULL AND dedupe_key LIKE 'year:'||?||':%'", iso(ctx), getSettings(db).profile.year); // you've updated it
  run(db, "UPDATE notifications SET dismissed_at=? WHERE kind='suggestion' AND dismissed_at IS NULL AND EXISTS (SELECT 1 FROM suggestions s WHERE s.id=subject_id AND s.state<>'pending')", iso(ctx));
  const rows = all(db, "SELECT id,kind,title,body,link,opportunity_id opportunityId,created_at createdAt,read_at readAt FROM notifications WHERE dismissed_at IS NULL AND (snoozed_until IS NULL OR snoozed_until<=?) ORDER BY created_at DESC LIMIT 100", day);
  return { items: rows, unread: rows.filter((r) => !r.readAt).length };
}
export const eventLabel = (t: string) => (t === "task" ? "Task" : EVENT_TYPES[t as EventType]);
