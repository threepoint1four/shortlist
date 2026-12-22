import {
  AREA, AUDIENCES, AUDIENCE_FILTERS, AVAILABILITY, CATEGORIES, EVENT_TYPES, GROUPS, LANES, LIST_ORDER, STATUSES, TYPES, eventMatters, groupOf,
  statusesIn, type Audience, type Category, type Profile, type Settings, type Trait, type Group, type GroupPage, type Lane, type OppDetail, type OppItem, type Status,
} from "../shared/model.ts";
import { addDays, daysBetween, isDate, lastDay } from "../shared/dates.ts";
import { all, insert, newId, one, patch, run, type DB, type Row } from "./db.ts";
import { iso, today, type Ctx } from "./context.ts";
import { compute, isSubmitted } from "./rank.ts";
import { NOT_NEEDED, quietOf, type Talk } from "./quiet.ts";
import { canonicalUrl, findMatch, keysFor, normalizeSeason } from "./normalize.ts";
import { UserError, getSettings, mustBeZone } from "./settings.ts";
import { checkEligibility, clean, guessCategory } from "./text.ts";
import { isAbroad, outOfReach, payScore, quality, signalsOf } from "./signals.ts";

// ---------- reading ----------

const CAMP = /\b(counsell?ors?|teaching assistant|camps?)\b/i;
const RULED_OUT = /^(Asks for|Limited to|Not open to|For high school|Full-time role|Doesn't offer visa|Listed for (?!bachelor|underclass))/;
/** Why a saved item probably isn't worth an application. Starring it, or planning to apply, always overrides this. */
function weakOf(o: Row, live: Row[], day: string, p: Profile): string {
  if (!["saved", "watching", "interested"].includes(o.status) || o.type === "outreach") return "";
  if (o.availability === "closed") return "It has closed";
  if (o.priority === "starred") return "";
  if (o.eligibility_state === "ineligible") return (o.eligibility as string).split(/\.\s+|\.$/).find((x) => RULED_OUT.test(x)) ?? "You don't meet the requirements";
  const deadlines = live.filter((e) => e.type === "deadline");
  if (deadlines.length && deadlines.every((e) => lastDay(e.date, e.precision) < day)) return "The deadline has passed";
  if (!o.url && !o.apply_url && !o.summary && !o.notes && !o.eligibility) return "No link or details saved";
  const pay = payScore(o.compensation), help = /"(travel|housing)"/.test(o.traits);
  if (CAMP.test(`${o.title} ${o.organization}`)) return "Camp or teaching job";
  // Free first-year programs at top names lead to interviews, so only the online ones count as weak.
  if (pay < 0 && !help && !(o.standing === 2 && o.audience === "under" && !/virtual|online|remote/i.test(`${o.compensation} ${o.location}`))) return /virtual|online|remote/i.test(`${o.compensation} ${o.location}`) ? "Online and unpaid" : "Unpaid";
  const far = outOfReach({ title: o.title, location: o.location, season: "", category: o.category, type: o.type, audience: o.audience }, p);
  if (far) return far;
  return o.priority === "low" && o.standing < 2 ? "Low priority, and not a big name" : "";
}
function laneOf(o: Row, live: Row[], day: string, weak: string): Lane {
  const g = groupOf(o.status as Status);
  if (g === "closed" || g === "waiting" || g === "next") return g;
  if (g === "preparing") return "doing";
  if (weak) return "skip";
  const due = (t: string) => { const l = live.filter((e) => e.type === t && e.precision !== "month"); return l.length > 0 && l.every((e) => e.date <= day); };
  return ["open", "rolling"].includes(o.availability) || due("opening") || due("target") || (o.availability === "unknown" && live.some((e) => e.type === "deadline" && lastDay(e.date, e.precision) >= day)) ? "apply" : "later";
}
export function toItem(o: Row, tasks: Row[], events: Row[], day: string, s: Settings, talk: Talk = {}): OppItem & { actionable: boolean } {
  const p = s.profile, c = compute(o, tasks, events, day, quietOf(o, tasks, events, talk, s, day)), traits: Trait[] = JSON.parse(o.traits), signals = { audience: o.audience as Audience, traits, standing: o.standing as 0 };
  const merit = (p.topics[o.category as Category] ?? 0) * 8 + quality({ ...signals, abroad: isAbroad(o.location, o.title) }, p)
    + ({ starred: 26, normal: 0, low: -30 } as Record<string, number>)[o.priority]! + ({ eligible: 8, uncertain: 0, ineligible: -60 } as Record<string, number>)[o.eligibility_state]! - (o.availability === "closed" ? 40 : 0) + payScore(o.compensation);
  const live = events.filter((e) => !e.done_at), weak = weakOf(o, live, day, p);
  return {
    id: o.id, title: o.title, organization: o.organization, category: o.category, type: o.type, status: o.status, group: groupOf(o.status),
    priority: o.priority, season: o.season, availability: o.availability, url: o.url, applyUrl: o.apply_url, eligibilityState: o.eligibility_state,
    extraction: o.extraction, snoozedUntil: o.snoozed_until, archivedAt: o.archived_at, appliedOn: o.applied_on, held: o.status === "watching" && o.availability === "upcoming" && live.some((e) => e.source === "later" && e.date > day), tags: JSON.parse(o.tags),
    next: c.next, nextDate: c.nextDate, progress: c.progress, score: c.score, merit, ...signals, location: o.location, compensation: o.compensation, weak, lane: laneOf(o, live, day, weak), actionable: c.actionable && !weak, updatedAt: o.updated_at,
  };
}
const bucket = (rows: Row[]) => {
  const m = new Map<string, Row[]>();
  for (const r of rows) (m.get(r.opportunity_id) ?? m.set(r.opportunity_id, []).get(r.opportunity_id)!).push(r);
  return m;
};
export function loadItems(ctx: Ctx, where = "archived_at IS NULL", args: unknown[] = []) {
  const { db } = ctx, day = today(ctx), sub = `SELECT id FROM opportunities WHERE ${where}`;
  const opps = all(db, `SELECT * FROM opportunities WHERE ${where}`, ...args);
  const tasks = bucket(all(db, `SELECT * FROM tasks WHERE opportunity_id IN (${sub})`, ...args));
  const events = bucket(all(db, `SELECT * FROM events WHERE opportunity_id IN (${sub})`, ...args)), talk = talks(db, sub, args), s = getSettings(db);
  return opps.map((o) => toItem(o, tasks.get(o.id) ?? [], events.get(o.id) ?? [], day, s, talk.get(o.id)));
}
export const WAITING_NOW = `status IN (${statusesIn("waiting").map((s) => `'${s}'`).join(",")})`;
/** For everything you're waiting on: when you last logged hearing from them, and when it got its current status. */
const talks = (db: DB, sub: string, args: unknown[]) => new Map(all(db, `SELECT o.id, MAX(CASE WHEN h.kind='contact' THEN h.at END) contact, MAX(CASE WHEN h.to_status=o.status THEN h.at END) marked
  FROM opportunities o JOIN history h ON h.opportunity_id=o.id WHERE o.${WAITING_NOW} AND o.id IN (${sub}) GROUP BY o.id`, ...args).map((r) => [r.id as string, r as Talk]));

/** Class-year and quick filters, shared by Discover and your own list. Values are checked, so they're safe to inline. */
export function signalSql(q: { audience?: string; area?: string }): string[] {
  const out: string[] = [];
  if (q.audience && q.audience in AUDIENCE_FILTERS) out.push(`audience IN (${AUDIENCE_FILTERS[q.audience as "under"].is.map((a) => `'${a}'`).join(",")})`);
  for (const a of list(q.area)) if (a in AREA) out.push(`EXISTS (SELECT 1 FROM json_each(traits) WHERE value IN (${AREA[a as "sf"].map((t) => `'${t}'`).join(",")}))`);
  return out;
}
/** Reads a saved record again for class year, travel help, standing and so on. Your own class-year choice is kept. */
export function refreshSignals(ctx: Ctx, id: string) {
  const { db } = ctx, o = one(db, "SELECT * FROM opportunities WHERE id=?", id);
  if (!o) return;
  const from = one(db, "SELECT description, degrees FROM discoveries WHERE opportunity_id=? AND description<>'' ORDER BY first_seen_at DESC LIMIT 1", id);
  const text = [o.eligibility, o.summary, o.requirements, o.funding, from?.description].filter(Boolean).join(". "), g = signalsOf({ ...o, text } as any, today(ctx)), row: Row = { traits: JSON.stringify(g.traits), standing: g.standing };
  if (!isUserSet(ctx, id, "audience")) row.audience = g.audience;
  if ((from || o.eligibility) && !one(db, "SELECT 1 FROM field_meta WHERE opportunity_id=? AND field='eligibilityState'", id)) {
    const e = checkEligibility(`${o.title}. ${from?.description ?? text}`, from ? JSON.parse(from.degrees) : [], getSettings(db).profile, o.organization, today(ctx));
    row.eligibility_state = e.state;
    // Words this app filled in shouldn't contradict what it now knows. Anything you typed is left alone.
    if (from && e.state === "ineligible" && one(db, "SELECT 1 FROM field_meta WHERE opportunity_id=? AND field='eligibility' AND source='discovery' AND confirmed=0", id)) row.eligibility = [...e.notes, ...e.checks].join(". ");
  }
  patch(db, "opportunities", id, row);
}
export const refreshAll = (ctx: Ctx) => ctx.db.transaction(() => { for (const o of all(ctx.db, "SELECT id FROM opportunities")) refreshSignals(ctx, o.id); })();

export interface ListQuery {
  view?: string; groupBy?: string; sort?: string; q?: string; season?: string; category?: string; priority?: string; status?: string;
  deadline?: string; eligibility?: string; audience?: string; area?: string; tag?: string; archived?: string; closed?: string; group?: string; limit?: string; offset?: string; per?: string;
}
const DEADLINE_WINDOWS = [
  { key: "overdue", label: "Overdue" }, { key: "week", label: "Next 7 days" }, { key: "month", label: "Next 30 days" },
  { key: "later", label: "Later" }, { key: "none", label: "No date" },
];
function windowOf(i: OppItem, day: string) {
  if (!i.nextDate) return "none";
  const d = daysBetween(day, lastDay(i.nextDate.date, i.nextDate.precision));
  return i.nextDate.overdue ? "overdue" : d <= 7 ? "week" : d <= 30 ? "month" : "later";
}
const list = (s?: string) => (s ? s.split(",").filter(Boolean) : []);

function filtered(ctx: Ctx, q: ListQuery) {
  const where = [q.archived === "1" ? "archived_at IS NOT NULL" : "archived_at IS NULL"], args: unknown[] = [];
  const isIn = (col: string, v?: string) => { const l = list(v); if (l.length) { where.push(`${col} IN (${l.map(() => "?").join(",")})`); args.push(...l); } };
  isIn("category", q.category); isIn("priority", q.priority); isIn("status", q.status); isIn("season", q.season); isIn("eligibility_state", q.eligibility);
  where.push(...signalSql(q));
  if (q.tag) { where.push("EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)"); args.push(q.tag); }
  if (q.view === "applications") {
    const groups = q.closed === "1" ? ["preparing", "waiting", "next", "closed"] : ["preparing", "waiting", "next"];
    where.push(`status IN (${Object.entries(STATUSES).filter(([k, s]) => groups.includes(s.group) && k !== "skipped").map(([k]) => `'${k}'`).join(",")})`);
  }
  for (const word of (q.q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const cats = Object.entries(CATEGORIES).filter(([, l]) => l.toLowerCase().includes(word)).map(([k]) => k);
    where.push(`(lower(title||' '||organization||' '||notes||' '||tags||' '||professor||' '||lab||' '||location||' '||season) LIKE ? ESCAPE '\\'${cats.length ? ` OR category IN (${cats.map((c) => `'${c}'`).join(",")})` : ""})`);
    args.push(`%${word.replace(/[\\%_]/g, "\\$&")}%`);
  }
  const day = today(ctx);
  let items = loadItems(ctx, where.join(" AND "), args);
  const windows = list(q.deadline);
  if (windows.length) items = items.filter((i) => windows.includes(windowOf(i, day)));
  // Things you haven't started are ordered by how good they are, with a nudge for close dates. Work under way is ordered by urgency.
  const best = (i: OppItem) => { const idle = i.group === "saved" || i.group === "shortlisted", missed = i.nextDate?.overdue && i.nextDate.type === "deadline"; return idle ? i.merit + (missed ? -50 : i.score * 0.35) : i.score + i.merit * 0.25; };
  const byDate = (a: OppItem, b: OppItem) => (a.nextDate?.date ?? "9999").localeCompare(b.nextDate?.date ?? "9999");
  const sorts: Record<string, (a: OppItem, b: OppItem) => number> = {
    action: (a, b) => best(b) - best(a) || byDate(a, b) || b.updatedAt.localeCompare(a.updatedAt),
    urgent: (a, b) => b.score - a.score || byDate(a, b) || b.merit - a.merit,
    date: (a, b) => byDate(a, b) || b.score - a.score, title: (a, b) => a.title.localeCompare(b.title),
    organization: (a, b) => a.organization.localeCompare(b.organization) || a.title.localeCompare(b.title), recent: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  };
  return { items: items.sort(sorts[q.sort ?? "action"] ?? sorts.action), day };
}

/** Counts cover every match. Rows are paged, so a collapsed or long section never ships its hidden rows. */
export function listGroups(ctx: Ctx, q: ListQuery): { total: number; groups: GroupPage[] } {
  const { items, day } = filtered(ctx, q);
  const by = q.groupBy ?? "stage";
  const keyOf = by === "lane" ? (i: OppItem) => i.lane : by === "category" ? (i: OppItem) => i.category : by === "deadline" ? (i: OppItem) => windowOf(i, day) : (i: OppItem) => i.group;
  const defs: { key: string; label: string }[] = by === "lane" ? [...LANES] : by === "category" ? Object.entries(CATEGORIES).map(([key, label]) => ({ key, label }))
    : by === "deadline" ? DEADLINE_WINDOWS : LIST_ORDER.map((k) => GROUPS.find((g) => g.key === k)!);
  const buckets = new Map<string, OppItem[]>(defs.map((d) => [d.key, []]));
  for (const i of items) buckets.get(keyOf(i))?.push(i);
  const per = Math.min(Number(q.per) || 5, 100), offset = Number(q.offset) || 0, limit = Math.min(Number(q.limit) || 50, 200);
  const groups = defs.filter((d) => !q.group || d.key === q.group).map((d) => {
    const rows = buckets.get(d.key)!;
    return { ...d, total: rows.length, items: q.group ? rows.slice(offset, offset + limit) : rows.slice(0, by === "lane" && d.key === "apply" ? Math.max(per, 12) : per) };
  });
  return { total: items.length, groups: by === "stage" ? groups : groups.filter((g) => g.total || q.group) };
}
export const listIds = (ctx: Ctx, q: ListQuery) => filtered(ctx, q).items.map((i) => i.id);

export function facets(ctx: Ctx) {
  return {
    seasons: all(ctx.db, "SELECT season, COUNT(*) n FROM opportunities WHERE season<>'' AND archived_at IS NULL GROUP BY season ORDER BY n DESC LIMIT 30").map((r) => r.season),
    tags: all(ctx.db, "SELECT DISTINCT value v FROM opportunities, json_each(tags) ORDER BY v LIMIT 100").map((r) => r.v),
  };
}

export function mustGet(db: DB, id: string): Row {
  const o = one(db, "SELECT * FROM opportunities WHERE id=?", id);
  if (!o) throw new UserError("That opportunity no longer exists.", 404);
  return o;
}
export function detail(ctx: Ctx, id: string): OppDetail {
  const { db } = ctx, o = mustGet(db, id);
  const tasks = all(db, "SELECT * FROM tasks WHERE opportunity_id=? ORDER BY done_at IS NOT NULL, due IS NULL, due, created_at", id);
  const events = all(db, "SELECT * FROM events WHERE opportunity_id=? ORDER BY date, time", id);
  const { actionable: _, ...item } = toItem(o, tasks, events, today(ctx), getSettings(db), talks(db, "SELECT ?", [id]).get(id));
  return {
    ...item, location: o.location, compensation: o.compensation, eligibility: o.eligibility, requirements: o.requirements, summary: o.summary, notes: o.notes,
    appliedUnknown: !!o.applied_unknown, watch: !!o.watch, watchCheckedAt: o.watch_checked_at, watchError: o.watch_error, extractionError: o.extraction_error, createdAt: o.created_at,
    research: { lab: o.lab, professor: o.professor, interests: o.interests, papers: o.papers, funding: o.funding, outcome: o.outcome },
    tasks: tasks.map((t) => ({ id: t.id, opportunityId: id, title: t.title, due: t.due, kind: t.kind, dependsOnOther: !!t.depends_on_other, doneAt: t.done_at, snoozedUntil: t.snoozed_until })),
    events: events.map((e) => ({ id: e.id, opportunityId: id, type: e.type, date: e.date, time: e.time, timezone: e.timezone, precision: e.precision, confirmed: !!e.confirmed, note: e.note, source: e.source, doneAt: e.done_at })),
    links: all(db, "SELECT id,label,url,kind FROM links WHERE opportunity_id=? ORDER BY created_at", id) as any,
    contacts: all(db, "SELECT id,name,role,email FROM contacts WHERE opportunity_id=? ORDER BY created_at", id) as any,
    history: all(db, "SELECT id,kind,text,at,source FROM history WHERE opportunity_id=? ORDER BY id DESC LIMIT 100", id) as any,
    fields: all(db, "SELECT * FROM field_meta WHERE opportunity_id=?", id).map((f) => ({ field: f.field, source: f.source, confirmed: !!f.confirmed, evidence: f.evidence, sourceUrl: f.source_url, checkedAt: f.checked_at })),
  };
}

// ---------- undo ----------

const CHILD = ["tasks", "events", "links", "contacts"] as const;
const snap = (db: DB, id: string) => {
  const opp = one(db, "SELECT * FROM opportunities WHERE id=?", id);
  return opp ? { opp, ...Object.fromEntries(CHILD.map((t) => [t, all(db, `SELECT * FROM ${t} WHERE opportunity_id=?`, id)])) } as Row : null;
};
const extraSnap = (db: DB, x: { discoveries?: string[]; suggestions?: string[] }) => ({
  discoveries: (x.discoveries ?? []).map((id) => one(db, "SELECT id,state,snoozed_until,feedback,opportunity_id,similar_id FROM discoveries WHERE id=?", id)).filter(Boolean) as Row[],
  suggestions: (x.suggestions ?? []).map((id) => one(db, "SELECT id,state,opportunity_id FROM suggestions WHERE id=?", id)).filter(Boolean) as Row[],
});

/** Runs a change and records enough to reverse exactly what it touched. `fn` returns ids it created. */
export function withUndo(ctx: Ctx, label: string, touch: { opps?: string[]; discoveries?: string[]; suggestions?: string[] }, fn: () => { created?: string[] } | void): { created: string[]; undoId: string } {
  const { db } = ctx;
  return db.transaction(() => {
    const ids = touch.opps ?? [], before = ids.map((id) => snap(db, id)), extra = extraSnap(db, touch);
    const created = fn()?.created ?? [];
    const undoId = newId();
    const opps = [...ids.map((id, i) => ({ id, before: before[i], after: snap(db, id) })), ...created.map((id) => ({ id, before: null, after: snap(db, id) }))];
    insert(db, "undo", { id: undoId, label, payload: JSON.stringify({ opps, extra }), created_at: iso(ctx), undone_at: null });
    run(db, "DELETE FROM undo WHERE created_at < ?", new Date(ctx.now().getTime() - 7 * 864e5).toISOString());
    return { created, undoId };
  })();
}
export function undo(ctx: Ctx, undoId: string) {
  const { db } = ctx;
  return db.transaction(() => {
    const u = one(db, "SELECT * FROM undo WHERE id=?", undoId);
    if (!u) throw new UserError("That change is too old to undo.", 404);
    if (u.undone_at) return { label: u.label };
    const { opps, extra } = JSON.parse(u.payload);
    for (const { id, before, after } of opps) {
      if (!before) { run(db, "DELETE FROM opportunities WHERE id=?", id); continue; }
      const now = one(db, "SELECT * FROM opportunities WHERE id=?", id);
      if (!now) continue;
      // Put back only fields this action changed and nobody has edited since.
      const back: Row = {};
      for (const k of Object.keys(before.opp)) if (k !== "updated_at" && before.opp[k] !== after.opp[k] && now[k] === after.opp[k]) back[k] = before.opp[k];
      patch(db, "opportunities", id, { ...back, updated_at: iso(ctx) });
      for (const t of CHILD) {
        const was = new Map<string, Row>(before[t].map((r: Row) => [r.id, r])), then = new Map<string, Row>(after[t].map((r: Row) => [r.id, r]));
        for (const [cid, r] of was) {
          const cur = one(db, `SELECT * FROM ${t} WHERE id=?`, cid);
          if (!then.has(cid) && !cur) insert(db, t, r);
          else if (cur && JSON.stringify(then.get(cid)) === JSON.stringify(cur) && JSON.stringify(r) !== JSON.stringify(cur)) patch(db, t, cid, r);
        }
        for (const cid of then.keys()) if (!was.has(cid)) run(db, `DELETE FROM ${t} WHERE id=?`, cid);
      }
      log(ctx, id, "undo", `Undid: ${u.label}`);
    }
    for (const d of extra.discoveries) patch(db, "discoveries", d.id, d);
    for (const s of extra.suggestions) patch(db, "suggestions", s.id, s);
    run(db, "UPDATE undo SET undone_at=? WHERE id=?", iso(ctx), undoId);
    return { label: u.label as string };
  })();
}

// ---------- writing ----------

export function log(ctx: Ctx, id: string, kind: string, text: string, source = "user", from: string | null = null, to: string | null = null) {
  insert(ctx.db, "history", { opportunity_id: id, kind, text, from_status: from, to_status: to, source, at: iso(ctx) });
}
export function setMeta(ctx: Ctx, id: string, field: string, m: { source: string; confirmed?: boolean; evidence?: string; sourceUrl?: string }) {
  run(ctx.db, `INSERT INTO field_meta VALUES (?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET source=excluded.source, confirmed=excluded.confirmed, evidence=excluded.evidence, source_url=excluded.source_url, checked_at=excluded.checked_at`,
    id, field, m.source, m.confirmed ? 1 : 0, m.evidence ?? "", m.sourceUrl ?? "", iso(ctx));
}

export interface OppInput {
  title?: string; organization?: string; category?: string; type?: string; status?: string; priority?: string; season?: string; availability?: string;
  url?: string | null; applyUrl?: string | null; location?: string; compensation?: string; eligibility?: string; eligibilityState?: string; requirements?: string;
  summary?: string; notes?: string; tags?: string[]; watch?: boolean; snoozedUntil?: string | null; appliedOn?: string | null; appliedUnknown?: boolean;
  lab?: string; professor?: string; interests?: string; papers?: string; funding?: string; outcome?: string; audience?: string;
}
const TEXT = { title: 300, organization: 200, season: 40, location: 300, compensation: 200, eligibility: 3000, requirements: 5000, summary: 3000, notes: 20000, lab: 200, professor: 200, interests: 2000, papers: 4000, funding: 500, outcome: 1000 } as const;
const COLS: Record<string, string> = { applyUrl: "apply_url", eligibilityState: "eligibility_state", snoozedUntil: "snoozed_until" };
export function webUrl(s: string): string {
  const v = s.trim(), u = /^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(v) ? `https://${v}` : v;
  if (!canonicalUrl(u)) throw new UserError("Links need to start with http:// or https://.");
  return new URL(u).href;
}
function columns(input: OppInput): Row {
  const row: Row = {};
  const oneOf = (k: keyof OppInput, set: object | string[], label: string) => {
    if (input[k] === undefined) return;
    if (!(Array.isArray(set) ? set : Object.keys(set)).includes(input[k] as string)) throw new UserError(`That ${label} isn't one of the choices.`);
    row[COLS[k] ?? k] = input[k];
  };
  for (const k of Object.keys(TEXT) as (keyof typeof TEXT)[]) if (input[k] !== undefined) {
    const v = String(input[k] ?? "").trim().slice(0, TEXT[k]);
    row[k] = k === "season" ? normalizeSeason(v) || v : v;
  }
  if (row.title === "") throw new UserError("Give it a name so you can find it later.");
  oneOf("category", CATEGORIES, "category"); oneOf("type", TYPES, "type"); oneOf("priority", ["starred", "normal", "low"], "priority");
  oneOf("availability", AVAILABILITY, "availability"); oneOf("eligibilityState", ["eligible", "uncertain", "ineligible"], "eligibility"); oneOf("audience", ["", ...Object.keys(AUDIENCES)], "class year");
  for (const k of ["url", "applyUrl"] as const) if (input[k] !== undefined) row[COLS[k] ?? k] = input[k] ? webUrl(input[k]!) : null;
  if (input.tags) row.tags = JSON.stringify([...new Set(input.tags.map((t) => clean(t, 40)).filter(Boolean))].slice(0, 30));
  if (input.watch !== undefined) row.watch = input.watch ? 1 : 0;
  if (input.snoozedUntil !== undefined) { if (input.snoozedUntil && !isDate(input.snoozedUntil)) throw new UserError("Pick a valid date."); row.snoozed_until = input.snoozedUntil; }
  return row;
}
export function checkStatus(s: unknown): Status {
  if (typeof s !== "string" || !(s in STATUSES)) throw new UserError("That status isn't one of the choices.");
  return s as Status;
}
function appliedColumns(status: Status, a: { appliedOn?: string | null; appliedUnknown?: boolean }, prev?: Row): Row {
  if (a.appliedOn) { if (!isDate(a.appliedOn)) throw new UserError("Pick a valid submission date."); return { applied_on: a.appliedOn, applied_unknown: 0 }; }
  if (a.appliedUnknown || (status === "applied" && !prev?.applied_on)) return { applied_on: null, applied_unknown: 1 };
  return {};
}

export function createOpp(ctx: Ctx, input: OppInput, origin = "manual", userFields = true): string {
  const row = columns(input), status = checkStatus(input.status ?? "saved"), id = newId(), at = iso(ctx);
  if (!row.title) throw new UserError("Add a name, link, or note to identify it.");
  const text = `${row.title} ${row.organization ?? ""}`;
  row.category ??= guessCategory(text);
  row.type ??= row.category === "research" && row.professor ? "outreach" : ["reu", "summer", "fellowship", "competition", "math", "university"].includes(row.category) ? "program" : "role";
  row.season ??= /\b(spring|summer|fall|autumn|winter)\b.{0,4}20\d\d/i.test(row.title) ? normalizeSeason(row.title) : "";
  insert(ctx.db, "opportunities", { ...row, ...appliedColumns(status, input), ...keysFor({ title: row.title, organization: row.organization ?? "", url: row.url, applyUrl: row.apply_url }), id, status, origin, created_at: at, updated_at: at });
  if (userFields) for (const k of Object.keys(input)) if (k in TEXT || ["category", "type", "availability", "url", "applyUrl", "audience"].includes(k)) setMeta(ctx, id, k, { source: "user", confirmed: true });
  refreshSignals(ctx, id);
  log(ctx, id, "created", status === "saved" ? "Saved" : `Added as ${STATUSES[status].label.toLowerCase()}`, origin, null, status);
  return id;
}

export function updateOpp(ctx: Ctx, id: string, input: OppInput) {
  const o = mustGet(ctx.db, id), row = columns(input);
  const next = { ...o, ...row };
  Object.assign(row, keysFor({ title: next.title, organization: next.organization, url: next.url, applyUrl: next.apply_url }));
  if (input.appliedOn !== undefined || input.appliedUnknown) Object.assign(row, appliedColumns(o.status, input, o));
  patch(ctx.db, "opportunities", id, { ...row, updated_at: iso(ctx) });
  for (const k of Object.keys(input)) if (k in TEXT || ["category", "type", "availability", "url", "applyUrl", "eligibilityState", "audience"].includes(k)) setMeta(ctx, id, k, { source: "user", confirmed: true });
  refreshSignals(ctx, id);
  if (input.watch !== undefined && !!o.watch !== input.watch) log(ctx, id, "watch", input.watch ? "Started watching for changes" : "Stopped watching");
  if (input.snoozedUntil) log(ctx, id, "snooze", `Snoozed until ${input.snoozedUntil}`);
}

export function setStatus(ctx: Ctx, id: string, to: Status, opts: { appliedOn?: string | null; appliedUnknown?: boolean; source?: string } = {}) {
  const { db } = ctx, o = mustGet(db, id), from = o.status as Status, at = iso(ctx);
  if (from === to && !opts.appliedOn && !opts.appliedUnknown) return;
  patch(db, "opportunities", id, { status: to, ...(to === "applied" ? appliedColumns(to, opts, o) : {}), snoozed_until: null, updated_at: at });
  // Submitting retires the reminders to apply. References, assessments, and interviews stay.
  if (isSubmitted(to) && !isSubmitted(from)) run(db, "UPDATE tasks SET done_at=? WHERE opportunity_id=? AND kind='apply' AND done_at IS NULL", at, id);
  if (from !== to) log(ctx, id, "status", `${STATUSES[from].label} to ${STATUSES[to].label}`, opts.source ?? "user", from, to);
  // A manual update answers any pending email that proposed the same thing.
  if (from !== to) run(db, "UPDATE suggestions SET state='superseded' WHERE state='pending' AND opportunity_id=? AND status=?", id, to);
}
/** Deleting keeps the record out of sight, so it can be undone or restored, and so importing or discovery won't bring it back. */
export function setArchived(ctx: Ctx, id: string, archived: boolean) {
  mustGet(ctx.db, id);
  patch(ctx.db, "opportunities", id, { archived_at: archived ? iso(ctx) : null, updated_at: iso(ctx) });
  log(ctx, id, "archive", archived ? "Deleted" : "Restored");
}

export function saveTask(ctx: Ctx, oppId: string, t: { id?: string; title?: string; due?: string | null; kind?: string; dependsOnOther?: boolean; done?: boolean; snoozedUntil?: string | null }) {
  const { db } = ctx;
  mustGet(db, oppId);
  if (t.due && !isDate(t.due) || t.snoozedUntil && !isDate(t.snoozedUntil)) throw new UserError("Pick a valid date.");
  if (t.title !== undefined && !t.title.trim()) throw new UserError("Describe the task in a few words.");
  if (t.kind && !["general", "apply", "reference", "follow_up"].includes(t.kind)) throw new UserError("That task type isn't one of the choices.");
  const row: Row = {};
  if (t.title !== undefined) row.title = clean(t.title, 300);
  if (t.due !== undefined) row.due = t.due || null;
  if (t.kind) row.kind = t.kind;
  if (t.dependsOnOther !== undefined) row.depends_on_other = t.dependsOnOther ? 1 : 0;
  if (t.snoozedUntil !== undefined) row.snoozed_until = t.snoozedUntil;
  if (t.done !== undefined) row.done_at = t.done ? iso(ctx) : null;
  let id = t.id;
  if (id) {
    const cur = one(db, "SELECT * FROM tasks WHERE id=? AND opportunity_id=?", id, oppId);
    if (!cur) throw new UserError("That task no longer exists.", 404);
    patch(db, "tasks", id, row);
    if (t.done !== undefined && !!cur.done_at !== t.done) log(ctx, oppId, "task", `${t.done ? "Finished" : "Reopened"}: ${cur.title}`);
  } else {
    if (!row.title) throw new UserError("Describe the task in a few words.");
    id = newId();
    if (/\b(reference|recommendation|recommender|letter)\b/i.test(row.title) && !t.kind) { row.kind = "reference"; row.depends_on_other ??= 1; }
    insert(db, "tasks", { ...row, id, opportunity_id: oppId, created_at: iso(ctx) });
  }
  patch(db, "opportunities", oppId, { updated_at: iso(ctx) });
  return id;
}

export function saveEvent(ctx: Ctx, oppId: string, e: { id?: string; type?: string; date?: string; time?: string | null; timezone?: string | null; precision?: string; confirmed?: boolean; note?: string; done?: boolean; source?: string }) {
  const { db } = ctx;
  mustGet(db, oppId);
  if (e.type && !(e.type in EVENT_TYPES)) throw new UserError("That date type isn't one of the choices.");
  if (e.date !== undefined && !isDate(e.date)) throw new UserError("Pick a valid date.");
  if (e.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(e.time)) throw new UserError("Times need to look like 17:00.");
  const row: Row = {};
  if (e.type) row.type = e.type;
  if (e.date) row.date = e.date;
  if (e.time !== undefined) { row.time = e.time || null; row.precision = e.time ? "time" : "day"; row.timezone = e.time ? mustBeZone(e.timezone || getSettings(db).timezone) : null; }
  if (e.precision && ["day", "month", "time"].includes(e.precision) && !e.time) row.precision = e.precision === "time" ? "day" : e.precision;
  if (e.note !== undefined) row.note = clean(e.note, 500);
  if (e.confirmed !== undefined) row.confirmed = e.confirmed ? 1 : 0;
  if (e.source) row.source = e.source;
  if (e.done !== undefined) row.done_at = e.done ? iso(ctx) : null;
  let id = e.id;
  if (id) {
    const cur = one(db, "SELECT * FROM events WHERE id=? AND opportunity_id=?", id, oppId);
    if (!cur) throw new UserError("That date no longer exists.", 404);
    if (row.time && !e.timezone && cur.timezone) row.timezone = cur.timezone; // it stays where it was set, wherever you are now
    if ((e.date && e.date !== cur.date) || e.time !== undefined) row.source = "user";
    if (e.done === false && cur.source === NOT_NEEDED) Object.assign(row, { source: "user", note: "" }); // it's needed after all
    patch(db, "events", id, row);
    if (e.date && e.date !== cur.date) log(ctx, oppId, "date", `${EVENT_TYPES[cur.type as keyof typeof EVENT_TYPES]} moved from ${cur.date} to ${e.date}`);
    if (e.done && !cur.done_at) log(ctx, oppId, "date", `Done: ${EVENT_TYPES[cur.type as keyof typeof EVENT_TYPES]} on ${cur.date}`);
  } else {
    if (!row.type || !row.date) throw new UserError("Pick a type and a date.");
    const dup = one(db, "SELECT id, confirmed FROM events WHERE opportunity_id=? AND type=? AND date=? AND COALESCE(time,'')=COALESCE(?,'')", oppId, row.type, row.date, row.time ?? null);
    if (dup) { if (row.confirmed && !dup.confirmed) patch(db, "events", dup.id, { confirmed: 1 }); return dup.id as string; }
    id = newId();
    insert(db, "events", { ...row, id, opportunity_id: oppId, created_at: iso(ctx) });
  }
  patch(db, "opportunities", oppId, { updated_at: iso(ctx) });
  return id;
}

/** Answers a nudge to follow up: you did, you will in a week, or there's no need. */
export function answerNudge(ctx: Ctx, id: string, answer: string) {
  const { db } = ctx, day = today(ctx), at = iso(ctx);
  mustGet(db, id);
  if (answer === "later") { saveEvent(ctx, id, { type: "follow_up", date: addDays(day, 7), confirmed: true }); return; }
  if (answer !== "done" && answer !== "never") throw new UserError("That action isn't available.");
  const done = answer === "done";
  insert(db, "events", { id: newId(), opportunity_id: id, type: "follow_up", date: day, precision: "day", confirmed: 1, note: done ? "" : "Not needed", source: done ? "nudge" : NOT_NEEDED, done_at: at, created_at: at });
  log(ctx, id, "date", done ? "Followed up" : "No follow-up needed");
  patch(db, "opportunities", id, { updated_at: at });
}

// ---------- quick add ----------

export interface QuickAdd { text: string; status?: string; appliedOn?: string | null; organization?: string; url?: string; priority?: string; force?: boolean; type?: string; professor?: string }
/** Saves right away from a name, link, or note. Reading the page happens later and can fail without losing anything. */
export function quickAdd(ctx: Ctx, q: QuickAdd) {
  const text = (q.text ?? "").trim(), found = q.url || text.match(/https?:\/\/\S+/)?.[0] || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(text) ? text : undefined);
  const url = found ? webUrl(found.replace(/[),.;]+$/, "")) : null;
  const rest = clean(found ? text.replace(found, " ") : text, 5000);
  if (!url && !rest) throw new UserError("Add a name, link, or note to identify it.");
  const at = rest.length <= 160 ? rest.match(/^(.{2,}?)\s+(?:at|@)\s+(.{2,})$/i) : null;
  const long = rest.length > 160;
  const placeholder = url ? new URL(url).hostname.replace(/^www\./, "") + (new URL(url).pathname.length > 1 ? decodeURIComponentSafe(new URL(url).pathname).slice(0, 60) : "") : "";
  const title = at ? at[1]! : long ? rest.slice(0, 80).replace(/\s\S*$/, "") : rest || placeholder;
  const organization = q.organization ?? (at ? at[2]! : "");
  const season = /\b(spring|summer|fall|autumn|winter)\b.{0,4}(20\d\d)/i.test(rest) ? normalizeSeason(rest) : "";
  const status = checkStatus(q.status ?? "saved");
  const match = findMatch(ctx.db, "opportunities", { title, organization, season, url });
  if (match.kind === "same" && !q.force) {
    const before = mustGet(ctx.db, match.row!.id);
    if (status === "applied" && !isSubmitted(before.status) && !before.archived_at)
      return { id: before.id as string, existing: true, ...withUndo(ctx, "Logged as applied", { opps: [before.id] }, () => { setStatus(ctx, before.id, "applied", { appliedOn: q.appliedOn, appliedUnknown: !q.appliedOn }); }) };
    return { id: before.id as string, existing: true, undoId: null };
  }
  const input: OppInput = { title, season, status, url, appliedOn: q.appliedOn, appliedUnknown: status === "applied" && !q.appliedOn };
  if (organization) input.organization = organization;
  if (q.priority) input.priority = q.priority;
  if (q.type) input.type = q.type;
  if (q.professor) input.professor = q.professor;
  if (long) input.notes = rest;
  const res = withUndo(ctx, "Added", {}, () => {
    const id = createOpp(ctx, input);
    if (!rest) run(ctx.db, "DELETE FROM field_meta WHERE opportunity_id=? AND field IN ('title')", id); // placeholder, free to be replaced
    run(ctx.db, "DELETE FROM field_meta WHERE opportunity_id=? AND field='season' AND ?=''", id, season);
    if (url) enqueueExtraction(ctx, id);
    return { created: [id] };
  });
  if (url) ctx.kick();
  return { id: res.created[0]!, existing: false, undoId: res.undoId, possible: match.kind === "possible" ? { id: match.row!.id as string, title: match.row!.title as string } : null };
}
const decodeURIComponentSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
export function enqueueExtraction(ctx: Ctx, id: string) {
  patch(ctx.db, "opportunities", id, { extraction: "pending", extraction_error: null });
  insert(ctx.db, "jobs", { id: newId(), kind: "extract", payload: JSON.stringify({ id }), run_after: iso(ctx), created_at: iso(ctx) });
}

// ---------- calendar ----------

export function calendar(ctx: Ctx, from: string, to: string) {
  const day = today(ctx);
  const ev = all(ctx.db, `SELECT e.*, o.title otitle, o.organization, o.status, COALESCE(o.apply_url, o.url) link FROM events e JOIN opportunities o ON o.id=e.opportunity_id
    WHERE o.archived_at IS NULL AND e.source<>'${NOT_NEEDED}' AND e.date BETWEEN ? AND ? ORDER BY e.date, e.time`, from, to);
  const ts = all(ctx.db, `SELECT t.*, o.title otitle, o.organization, o.status, COALESCE(o.apply_url, o.url) link FROM tasks t JOIN opportunities o ON o.id=t.opportunity_id
    WHERE o.archived_at IS NULL AND t.due BETWEEN ? AND ? ORDER BY t.due`, from, to);
  return [
    ...ev.map((e) => ({ id: e.id, opportunityId: e.opportunity_id, title: e.otitle, organization: e.organization, type: e.type, label: e.note, date: e.date, time: e.time, timezone: e.timezone, precision: e.precision, confirmed: !!e.confirmed, url: e.link as string | null, settled: !!e.done_at || !eventMatters(e.type, e.status), overdue: e.date < day })),
    ...ts.map((t) => ({ id: t.id, opportunityId: t.opportunity_id, title: t.otitle, organization: t.organization, type: "task", label: t.title, date: t.due, time: null, timezone: null, precision: "day", confirmed: true, url: t.link as string | null, settled: !!t.done_at || groupOf(t.status) === "closed" || (t.kind === "apply" && isSubmitted(t.status)), overdue: t.due < day })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "24").localeCompare(b.time ?? "24"));
}
export const agenda = (ctx: Ctx, days = 14, limit = 6) => calendar(ctx, today(ctx), addDays(today(ctx), days)).filter((e) => !e.settled && e.precision !== "month").slice(0, limit);
export type CalendarEntry = ReturnType<typeof calendar>[number];
export type GroupKey = Group;
export const isUserSet = (ctx: Ctx, id: string, field: string) => !!one(ctx.db, "SELECT 1 FROM field_meta WHERE opportunity_id=? AND field=? AND source='user'", id, field);
