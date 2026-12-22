import { CATEGORIES, STATUSES, type Category, type Mark, type Match, type Mine, type Profile, type Status } from "../shared/model.ts";
import { addDays, daysBetween, isDate } from "../shared/dates.ts";
import { iso, today, type Ctx } from "./context.ts";
import { all, insert, newId, one, patch, run, type Row } from "./db.ts";
import { ADAPTERS, type RawItem, type SourceResult } from "./sources/index.ts";
import { allowedByRobots } from "./sources/robots.ts";
import { atsRef, findMatch, keysFor, orgKey, sameProgram, seasonPast, titleKey } from "./normalize.ts";
import { EARLY, PICK_SCORE, TOO_EARLY, WAITING, backFor, fitsIn, older, summerFor, undated, youThen } from "./later.ts";
import { checkEligibility, clean, guessCategory } from "./text.ts";
import { factsFromAts, factsFromHtml, addAi, type Facts, payIn } from "./extract.ts";
import { UserError, getRaw, getSettings, setRaw } from "./settings.ts";
import { helpText, isAbroad, quality, signalsOf, type Signals, SIDE_ROLE, outOfReach, payScore } from "./signals.ts";
import { createOpp, isUserSet, refreshAll, refreshSignals, signalSql, loadItems, log, saveEvent, setMeta, setStatus, withUndo } from "./opps.ts";
import { notify } from "./notify.ts";
import { fromHtml } from "./html.ts";
import { isSubmitted } from "./rank.ts";

const KEEP_PER_SOURCE = 300, KEEP_EARLY = 100, ENRICH_PER_RUN = 30;

type Seed = { kind: string; label: string; config: Record<string, string>; since?: number };
const boards = (kind: string, list: string): Seed[] => list.trim().split(/\s*[,\n]\s*/).map((x) => { const [label, board] = x.split("=") as [string, string]; return { kind, label, config: { board }, since: 2 }; });
/** `since` is the release that added a source, so an update never brings back one you removed. */
export const DEFAULT_SOURCES: Seed[] = [
  { kind: "simplify", label: "Simplify internship list", config: {} },
  { kind: "underclass", label: "Underclassmen Opportunities", config: {}, since: 2 },
  { kind: "mathprograms", label: "MathPrograms.org", config: {} },
  { kind: "nsf_reu", label: "NSF REU awards", config: {} },
  { kind: "ashby", label: "Notion", config: { board: "notion" } },
  { kind: "greenhouse", label: "Scale AI", config: { board: "scaleai" } },
  { kind: "greenhouse", label: "Databricks", config: { board: "databricks" } },
  { kind: "greenhouse", label: "Jump Trading", config: { board: "jumptrading" } },
  { kind: "greenhouse", label: "Hudson River Trading", config: { board: "wehrtyou" } },
  // Startups, mostly in San Francisco. Several have no student roles today and are here to catch the first one.
  { kind: "ashby", label: "Kleiner Perkins Fellows", config: { board: "kleinerperkinsfellows", all: "1" }, since: 2 },
  ...boards("ashby", `Ramp=ramp, Mercor=mercor, Etched=etched, Exa=exa, Sierra=sierra, Perplexity=perplexity, Physical Intelligence=physicalintelligence, HUD=hud, Pika=pika, Benchling=benchling, Modal=modal, Baseten=baseten, Replit=replit, Eight Sleep=eightsleep, Crusoe=crusoe
    OpenAI=openai, Cognition=cognition, Decagon=decagon, Harvey=harvey, Kalshi=kalshi, Polymarket=polymarket, Novig=novig, Linear=linear, Supabase=supabase, ElevenLabs=elevenlabs, Greptile=greptile, Reflection AI=reflectionai, Thinking Machines=thinkingmachines`),
  ...boards("greenhouse", "Figma=figma, Figure AI=figureai, Neuralink=neuralink, Lightmatter=lightmatter, Verkada=verkada, Sigma Computing=sigmacomputing, Truveta=truveta, Together AI=togetherai, Anthropic=anthropic, Stripe=stripe, Waymo=waymo, Robinhood=robinhood, Coinbase=coinbase, Twitch=twitch, Optiver=optiverus, IMC Trading=imc, DRW=drweng, Akuna=akunacapital"),
  ...boards("lever", "Palantir=palantir, Zoox=zoox"),
];
const SEEDS = 2;
export function seedSources(ctx: Ctx) {
  const had = getRaw<number>(ctx.db, "sources_version") ?? (one(ctx.db, "SELECT 1 FROM settings WHERE key='sources_seeded'") ? 1 : 0);
  if (had >= SEEDS) return;
  const same = new Set(all(ctx.db, "SELECT kind, config FROM sources").map((s) => `${s.kind}:${JSON.parse(s.config).board ?? ""}`));
  for (const s of DEFAULT_SOURCES) if ((s.since ?? 1) > had && !same.has(`${s.kind}:${s.config.board ?? ""}`)) insert(ctx.db, "sources", { id: newId(), kind: s.kind, label: s.label, config: JSON.stringify(s.config), created_at: iso(ctx) });
  setRaw(ctx.db, "sources_version", SEEDS); setRaw(ctx.db, "sources_seeded", true);
}

// ---------- fit ----------

interface Taste { orgs: Map<string, number>; words: Map<string, number> }
/** Built only from buttons you pressed: Not relevant counts against, Save and Shortlist count for. */
export function taste(ctx: Ctx): Taste {
  const t: Taste = { orgs: new Map(), words: new Map() };
  for (const r of all(ctx.db, "SELECT org_key,title,organization,state,feedback FROM discoveries WHERE feedback IN ('not_relevant','liked','hide_org')")) {
    if (r.feedback === "hide_org") { t.orgs.set(r.org_key, -9); continue; } // about the company, not the kind of role
    const w = r.feedback === "liked" ? 1 : -1;
    t.orgs.set(r.org_key, (t.orgs.get(r.org_key) ?? 0) + w);
    for (const x of titleKey(r.title, r.organization).split(" ")) if (x.length > 3 && !["engineer", "software"].includes(x)) t.words.set(x, (t.words.get(x) ?? 0) + w);
  }
  return t;
}
const has = (text: string, term: string) => new RegExp(`(^|[^a-z0-9])${term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(text);


export interface FitInput extends Partial<Signals> { title: string; organization: string; category: Category; season: string; location: string; description: string; eligibility: string; deadline: string | null; availability: string; postedAt: string | null; compensation: string }
export function fit(d: FitInput, p: Profile, day: string, t?: Taste) {
  const text = `${d.title} ${d.description}`.toLowerCase(), title = d.title.toLowerCase();
  const startup = d.traits?.includes("startup") ?? false;
  let score = Math.max(p.topics[d.category] ?? 0, startup && d.category !== "other" ? p.topics.startup ?? 0 : 0) * 10;
  score += quality({ audience: d.audience ?? "", traits: d.traits ?? [], standing: d.standing ?? 0, abroad: !p.locations.some((l) => d.location.toLowerCase().includes(l.toLowerCase())) && isAbroad(d.location, d.title) }, p);
  const hits = [...new Set([...p.interests, ...p.skills])].filter((x) => x.trim().length > 1 && has(text, x.trim()));
  for (const h of hits.slice(0, 4)) score += has(title, h.trim()) ? 9 : 5;
  score += payScore(d.compensation);
  // Big names that don't say who can apply usually fill up with juniors. Startups decide case by case.
  if ((p.year === "first-year" || p.year === "sophomore") && d.eligibility === "uncertain" && !startup && (d.standing ?? 0) === 2) score -= 9;
  if (SIDE_ROLE.test(title)) score -= 24;
  else if (d.category === "startup" && guessCategory(d.title) === "other") score -= 6; // a startup role outside your field
  if (p.seasons.length && d.season) score += p.seasons.includes(d.season) ? 12 : -14;
  if (p.locations.length && d.location) score += p.locations.some((l) => d.location.toLowerCase().includes(l.toLowerCase())) || (p.remote && /remote/i.test(d.location)) ? 8 : -4;
  if (p.needsFunding && (d.compensation || d.category === "reu")) score += 4;
  score += d.eligibility === "eligible" ? 16 : d.eligibility === "ineligible" ? -200 : 0;
  if (d.postedAt) { const age = daysBetween(d.postedAt, day); score += age <= 3 ? 8 : age <= 14 ? 5 : age > 120 ? -6 : 0; }
  if (d.deadline) { const left = daysBetween(day, d.deadline); score += left < 0 ? -200 : left <= 3 ? 6 : left <= 21 ? 12 : 5; } else if (d.availability === "rolling") score += 6;
  if (d.availability === "closed") score -= 200;
  if (t) {
    score += Math.max(-12, Math.min(6, (t.orgs.get(orgKey(d.organization)) ?? 0) * 6));
    score += Math.max(-18, Math.min(8, titleKey(d.title, d.organization).split(" ").reduce((s, w) => s + (t.words.get(w) ?? 0) * 3, 0)));
  }
  return { score, hits };
}
const fitRow = (r: Row, p: Profile, day: string, t?: Taste) => fit({ ...r, postedAt: r.posted_at, traits: typeof r.traits === "string" ? JSON.parse(r.traits) : r.traits } as any, p, day, t);
type Listing = { title: string; organization: string; description: string; location: string; compensation: string; category: string; season: string; type?: string; degrees: string[]; deadline: string | null; availability: string; postedAt: string | null };
/** Everything worked out about one listing from what it says: who can apply, what it offers, how well it suits you, and when you'd fit if it's too soon. */
function judge(d: Listing, p: Profile, day: string, t: Taste) {
  const g = signalsOf({ ...d, text: d.description }, day), e = checkEligibility(`${d.title}. ${d.description}`, d.degrees, p, d.organization, day), fits = fitsIn(d.season, e.wait, p, day);
  // Silence from a posting nobody could open isn't the same as a posting that doesn't say.
  if (!d.description.trim()) e.checks = e.checks.map((x) => (x === "Class-year requirements aren't stated" ? "The posting couldn't be read, so open it to see who can apply" : x));
  // One you're too early for is judged as the person you'll be by then. This year's dates don't matter to it.
  const you = fits ? older(p, e.wait) : p, view = { ...d, ...g, category: d.category as Category, eligibility: e.state as string, ...(fits && { eligibility: "eligible", season: "", deadline: null, availability: "open", postedAt: null }) };
  const weak = outOfReach({ ...d, audience: g.audience }, you) || (p.year && e.checks.includes("Prefers graduate students") ? "Prefers graduate students" : "") || e.checks.find((x) => /^Prefers graduation (?!.*Add yours)/.test(x)) || "";
  return { e, g, fits, weak, score: fit(view, you, day, t).score - (weak ? 40 : 0) - (fits ? EARLY : 0) };
}

// ---------- one run ----------

export async function runDiscovery(ctx: Ctx, onlySource?: string): Promise<{ added: number; checked: number; failed: string[]; text: string }> {
  const { db } = ctx, failed: string[] = [];
  let added = 0, checked = 0;
  const sources = all(db, "SELECT * FROM sources WHERE enabled=1 AND id=COALESCE(?,id) ORDER BY created_at, rowid", onlySource ?? null), profile = getSettings(db).profile;
  // Reading happens a few at a time. Saving stays in order, so the same listing merges the same way every day.
  const queue = [...sources], reads = new Map<string, { res?: SourceResult; error?: Error }>();
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) try { const c = JSON.parse(s.config); reads.set(s.id, { res: ctx.read ? await ctx.read(s.kind, { ...c, label: s.label }) : await ADAPTERS[s.kind]!.fetch(ctx, { ...c, label: s.label }, profile) }); } catch (e) { reads.set(s.id, { error: e as Error }); }
  }));
  for (const s of sources) {
    const at = iso(ctx), { res, error } = reads.get(s.id)!;
    try {
      if (!res) throw error;
      const n = db.transaction(() => ingest(ctx, s, res.items, res.complete, res.checkedAt))();
      added += n; checked += res.items.length;
      patch(db, "sources", s.id, { last_checked_at: res.checkedAt ?? at, last_success_at: res.checkedAt ?? at, last_error: null, last_count: res.items.length });
    } catch (e) {
      failed.push(s.label);
      patch(db, "sources", s.id, { last_checked_at: at, last_error: clean((e as Error).message, 300) });
    }
  }
  rescore(ctx);
  if (!ctx.read) await enrich(ctx);
  if (!onlySource) await checkWatched(ctx);
  rescore(ctx);
  // Read the count back rather than trusting the running total: later sources can merge into earlier finds.
  const strong = added ? all(db, "SELECT id FROM discoveries WHERE state='new' AND first_seen_at>=? AND score>=30", new Date(ctx.now().getTime() - 6 * 36e5).toISOString()).length : 0;
  if (strong) notify(ctx, { key: `matches:${today(ctx)}`, kind: "matches", title: `${strong} new ${strong === 1 ? "match" : "matches"} to look through`, link: "/discover" });
  for (const label of failed) notify(ctx, { key: `source:${label}:${today(ctx)}`, kind: "sync", title: `${label} couldn't be checked`, body: "Your saved items aren't affected. It will be tried again tomorrow.", link: "/settings/sources" });
  return { added, checked, failed, text: `Checked ${checked.toLocaleString("en-US")} listings, found ${added} new${failed.length ? `. Couldn't check ${failed.join(", ")}` : ""}` };
}

/** Merges a source's listings into discoveries. Nothing here touches your saved library except to notice a match. */
export function ingest(ctx: Ctx, source: Row, items: RawItem[], complete: boolean, checkedAt = iso(ctx)): number {
  const { db } = ctx, at = iso(ctx), day = today(ctx), p = getSettings(db).profile, liked = taste(ctx);
  const known = new Map(all(db, "SELECT external_id, discovery_id FROM discovery_sources WHERE source_id=?", source.id).map((r) => [r.external_id as string, r.discovery_id as string]));
  const seen = new Set<string>(), fresh: ({ i: RawItem } & ReturnType<typeof judge>)[] = [];
  const touch = db.prepare("UPDATE discovery_sources SET seen_at=? WHERE source_id=? AND external_id=?");
  for (const i of items) {
    seen.add(i.externalId);
    const id = known.get(i.externalId);
    if (id) {
      touch.run(at, source.id, i.externalId);
      const d = one(db, "SELECT * FROM discoveries WHERE id=?", id)!;
      const change: Row = { checked_at: checkedAt };
      if (i.deadline && i.deadline !== d.deadline) { change.deadline = i.deadline; change.deadline_confirmed = i.deadlineConfirmed ? 1 : 0; if (d.opportunity_id) deadlineMoved(ctx, d, i.deadline, source.label); }
      if (!d.description && i.description) change.description = i.description;
      if (i.readAt && i.readAt > (d.enriched_at ?? "")) Object.assign(change, { enriched_at: i.readAt, description: i.description || d.description, compensation: i.compensation || d.compensation, availability: i.availability ?? d.availability });
      if (d.state === "gone") change.state = d.opportunity_id ? "saved" : "new";
      patch(db, "discoveries", id, change);
      continue;
    }
    if (seasonPast(i.season, day) || (i.deadline && i.deadline < day) || !(p.topics[i.category] ?? 0)) continue;
    fresh.push({ i, ...judge({ title: i.title, organization: i.organization, description: i.description ?? "", location: i.location ?? "", compensation: i.compensation ?? "", category: i.category, season: i.season, type: i.type, degrees: i.degrees ?? [], deadline: i.deadline ?? null, availability: i.availability ?? "unknown", postedAt: i.postedAt ?? null }, p, day, liked) });
  }
  let added = 0;
  const hidden = new Set(all(db, "SELECT DISTINCT org_key FROM discoveries WHERE feedback='hide_org' AND state='dismissed'").map((r) => r.org_key));
  const best = fresh.sort((a, b) => b.score - a.score), room = (l: typeof fresh, n: number) => l.slice(0, n);
  // Roles for a later year have room of their own, so a long list can't crowd them out.
  for (const { i, e, g, fits, weak, score } of [...room(best.filter((x) => !x.fits), KEEP_PER_SOURCE), ...room(best.filter((x) => x.fits && !x.weak && x.score >= PICK_SCORE - EARLY), KEEP_EARLY)]) {
    const attach = (id: string) => run(db, "INSERT OR REPLACE INTO discovery_sources VALUES (?,?,?,?,?)", id, source.id, i.externalId, i.url, at);
    const m = findMatch(db, "discoveries", i);
    if (m.kind === "same") {
      attach(m.row!.id);
      patch(db, "discoveries", m.row!.id, { checked_at: checkedAt, ...(i.deadline && !m.row!.deadline ? { deadline: i.deadline, deadline_confirmed: i.deadlineConfirmed ? 1 : 0 } : {}), ...(!m.row!.description && i.description ? { description: i.description } : {}), ...(!m.row!.season && i.season ? { season: i.season } : {}) });
      continue;
    }
    const lib = onList(ctx, i), id = i.id && !one(db, "SELECT 1 FROM discoveries WHERE id=?", i.id) ? i.id : newId();
    insert(db, "discoveries", {
      id, ...keysFor(i), title: i.title, organization: i.organization, category: i.category, type: i.type, season: i.season, url: i.url, location: i.location ?? "", compensation: i.compensation ?? "",
      description: i.description ?? "", degrees: JSON.stringify(i.degrees ?? []), eligibility: e.state, eligibility_notes: JSON.stringify(e.notes), eligibility_checks: JSON.stringify(e.checks),
      availability: i.availability ?? "unknown", deadline: i.deadline ?? null, deadline_confirmed: i.deadlineConfirmed ? 1 : 0, posted_at: i.postedAt ?? null, first_seen_at: at, checked_at: checkedAt, enriched_at: i.readAt ?? null,
      state: lib.kind === "same" ? "saved" : hidden.has(keysFor(i).org_key) ? "dismissed" : "new", weak, opportunity_id: lib.kind === "same" ? lib.row!.id : null,
      similar_id: lib.kind === "possible" ? `opp:${lib.row!.id}` : m.kind === "possible" ? `disc:${m.row!.id}` : null, score, fits, audience: g.audience, traits: JSON.stringify(g.traits), standing: g.standing,
    });
    attach(id);
    if (lib.kind !== "same") added++;
  }
  // A sudden near-empty feed is more likely a source problem than hundreds of closures.
  if (complete && items.length >= (source.last_count ?? 0) * 0.3) for (const [ext, id] of known) {
    if (seen.has(ext)) continue;
    run(db, "DELETE FROM discovery_sources WHERE source_id=? AND external_id=?", source.id, ext);
    if (one(db, "SELECT 1 FROM discovery_sources WHERE discovery_id=?", id)) continue;
    const d = one(db, "SELECT * FROM discoveries WHERE id=?", id)!;
    if (d.state === "new" || d.state === "snoozed") patch(db, "discoveries", id, { state: "gone" });
    if (d.opportunity_id) listingClosed(ctx, d.opportunity_id, `No longer listed on ${source.label}`);
  }
  return added;
}
const waitsForLater = (ctx: Ctx, oppId: string) => !!one(ctx.db, `SELECT 1 FROM opportunities WHERE id=? AND ${WAITING}`, oppId);
/** Finds a listing on your list. A role you're holding for a later year only counts once that year's posting is out. */
function onList(ctx: Ctx, d: { title: string; organization: string; season: string; url?: string | null }) {
  const m = findMatch(ctx.db, "opportunities", d), none = { kind: "none" as const, row: null };
  if (m.kind !== "possible" || !waitsForLater(ctx, m.row!.id)) return m;
  return !d.season && m.row!.season === summerFor(today(ctx)) ? { ...m, kind: "same" as const } : none;
}
function listingClosed(ctx: Ctx, oppId: string, why: string) {
  if (waitsForLater(ctx, oppId)) return; // this year's posting was always going to end
  const o = one(ctx.db, "SELECT * FROM opportunities WHERE id=?", oppId);
  if (!o || o.archived_at || o.availability === "closed" || isSubmitted(o.status)) return;
  if (!isUserSet(ctx, oppId, "availability")) { patch(ctx.db, "opportunities", oppId, { availability: "closed", updated_at: iso(ctx) }); setMeta(ctx, oppId, "availability", { source: "discovery", evidence: why }); }
  log(ctx, oppId, "watch", why, "discovery");
  notify(ctx, { key: `closed:${oppId}`, kind: "change", title: `${o.title} may have closed`, body: why, opportunityId: oppId });
}
function deadlineMoved(ctx: Ctx, d: Row, date: string, label: string) {
  if (waitsForLater(ctx, d.opportunity_id)) return;
  notify(ctx, { key: `deadline:${d.opportunity_id}:${date}`, kind: "change", title: `New deadline listed for ${d.title}`, body: `${label} now shows ${date}. Your saved date hasn't been changed.`, opportunityId: d.opportunity_id });
}

/** Ties listings to things already saved, so you never see your own list suggested back to you. */
function relink(ctx: Ctx, only?: string[]) {
  const { db } = ctx, mine = all(db, `SELECT id, title, organization, season, org_key, role_key, (${WAITING}) held FROM opportunities`);
  if (!mine.length) return;
  for (const d of only ? only.flatMap((id) => all(db, "SELECT id, title, organization, season, url, similar_id, role_key FROM discoveries WHERE id=? AND state='new' AND opportunity_id IS NULL", id)) : all(db, "SELECT id, title, organization, season, url, similar_id, role_key FROM discoveries WHERE state='new' AND opportunity_id IS NULL")) {
    const m = onList(ctx, d as never), near = m.kind === "none" ? mine.find((o) => !o.held && (!o.season || !d.season || o.season === d.season) && ((o.org_key && o.role_key === d.role_key) || sameProgram(o as never, d as never))) : m.row;
    if (m.kind === "same") patch(db, "discoveries", d.id, { state: "saved", opportunity_id: m.row!.id });
    else if (near && d.similar_id !== `opp:${near.id}`) patch(db, "discoveries", d.id, { similar_id: `opp:${near.id}` });
  }
}
/** Brings an existing tracker up to date after an update: new sources, and signals for everything already saved. */
export function catchUp(ctx: Ctx) { if (ctx.config.demo || !one(ctx.db, "SELECT 1 FROM account")) return; seedSources(ctx); rescore(ctx); }

/** Refreshes eligibility and fit for everything still waiting, so a profile edit takes effect everywhere. */
export function rescore(ctx: Ctx) {
  refreshAll(ctx); relink(ctx);
  const { db } = ctx, mine = all(ctx.db, "SELECT id, status, archived_at FROM opportunities"), pick = (f: (o: Row) => unknown) => new Set(mine.filter(f).map((o) => `opp:${o.id}`));
  const gone = pick((o) => o.archived_at), sent = pick((o) => isSubmitted(o.status));
  // What's already on your list sits lower here, what you've applied to goes to the bottom, and what you deleted stays gone.
  const held = (id: string | null) => (!id ? 0 : gone.has(id) ? 300 : sent.has(id) ? 80 : id.startsWith("opp:") ? 45 : 0);
  const p = getSettings(db).profile, day = today(ctx), t = taste(ctx);
  const up = db.prepare("UPDATE discoveries SET eligibility=?, eligibility_notes=?, eligibility_checks=?, score=?, fits=?, audience=?, traits=?, standing=?, weak=? WHERE id=?");
  db.transaction(() => {
    run(db, "UPDATE discoveries SET state='new', snoozed_until=NULL WHERE state='snoozed' AND snoozed_until<=?", day);
    for (const r of all(db, "SELECT * FROM discoveries WHERE state IN ('new','snoozed') OR (state='gone' AND eligibility='ineligible')")) {
      // Amounts read by an earlier version could be a company's funding, so anything without a unit is read again.
      if (r.compensation ? /^\$[\d.,]+\.?$|^Stipend/.test(r.compensation) : r.description.includes("$")) { const pay = payIn(r.description); if (pay !== r.compensation) patch(db, "discoveries", r.id, { compensation: (r.compensation = pay) }); }
      const seen = r.state === "gone" ? r.checked_at.slice(0, 10) as string : day, you = youThen(p, seen, day);
      if (!you) continue;
      const { e, g, fits, weak, score } = judge({ ...r, degrees: JSON.parse(r.degrees), postedAt: r.posted_at } as never, you, seen, t);
      up.run(e.state, JSON.stringify(e.notes), JSON.stringify(e.checks), score - held(r.similar_id), fits && !seasonPast(fits, day) ? fits : "", g.audience, JSON.stringify(g.traits), g.standing, weak, r.id);
    }
    bringBack(ctx);
  })();
}

// ---------- waiting for your year ----------

/** Puts a role you're too early for on your list, held until the August before the summer you'd fit. */
function holdForLater(ctx: Ctx, d: Row) {
  const { db } = ctx, day = today(ctx), back = backFor(d.fits), why = tooSoonFor(JSON.parse(d.eligibility_notes)), old = d.season || summerFor(d.checked_at.slice(0, 10));
  return withUndo(ctx, "Reminder set", { discoveries: [d.id] }, () => {
    const id = createOpp(ctx, { title: undated(d.title), organization: d.organization, category: d.category, type: d.type, season: d.fits, location: d.location, availability: "upcoming", status: "watching", eligibility: `You'd fit for ${d.fits}. The ${old} posting: ${why}`, ...(back > day && { snoozedUntil: back }) }, "discovery", false);
    for (const f of ["title", "organization", "season", "location", "availability", "eligibility"]) setMeta(ctx, id, f, { source: "discovery", confirmed: false, sourceUrl: d.url });
    setMeta(ctx, id, "eligibilityState", { source: "later", evidence: why }); // this year's posting doesn't decide it
    patch(db, "opportunities", id, { eligibility_state: "uncertain" });
    saveEvent(ctx, id, { type: "target", date: back > day ? back : day, confirmed: true, note: `Look for the ${d.fits} posting`, source: "later" });
    insert(db, "links", { id: newId(), opportunity_id: id, label: `${old} posting`, url: d.url, kind: "other", created_at: iso(ctx) });
    patch(db, "discoveries", d.id, { state: "saved", opportunity_id: id, feedback: "liked" });
    refreshSignals(ctx, id);
    return { created: [id] };
  });
}
/** The part of the verdict that's about timing. */
const tooSoonFor = (notes: string[]) => notes.filter((n) => /^(Asks for|Limited to|Not open to)/.test(n)).join(". ");
/** When a role you're holding is posted for your year, the new posting takes its place and it comes back early. */
function bringBack(ctx: Ctx) {
  const { db } = ctx;
  for (const o of all(db, `SELECT * FROM opportunities WHERE ${WAITING}`)) {
    const d = all(db, "SELECT * FROM discoveries WHERE org_key=? AND org_key<>'' AND state IN ('new','snoozed','saved') AND (opportunity_id IS NULL OR opportunity_id=?) AND eligibility<>'ineligible' AND availability<>'closed' ORDER BY score DESC", o.org_key, o.id)
      .find((x) => (x.season || summerFor(x.first_seen_at.slice(0, 10))) === o.season && (x.role_key === o.role_key || sameProgram(x as never, o as never)));
    if (!d) continue;
    patch(db, "opportunities", o.id, { url: d.url, availability: d.availability === "unknown" ? "open" : d.availability, status: "interested", snoozed_until: null, location: d.location || o.location, compensation: d.compensation || o.compensation, eligibility: [...JSON.parse(d.eligibility_notes), ...JSON.parse(d.eligibility_checks)].join(". "), ...keysFor({ title: o.title, organization: o.organization, url: d.url }), updated_at: iso(ctx) });
    run(db, "DELETE FROM field_meta WHERE opportunity_id=? AND field='eligibilityState' AND source='later'", o.id);
    run(db, "UPDATE events SET done_at=? WHERE opportunity_id=? AND source='later' AND done_at IS NULL", iso(ctx), o.id);
    if (d.deadline) saveEvent(ctx, o.id, { type: "deadline", date: d.deadline, confirmed: !!d.deadline_confirmed, source: "discovery" });
    patch(db, "discoveries", d.id, { state: "saved", opportunity_id: o.id, similar_id: null });
    refreshSignals(ctx, o.id);
    log(ctx, o.id, "watch", `Posted for ${o.season}`, "discovery");
    notify(ctx, { key: `again:${o.id}`, kind: "change", title: `${o.title} is open again`, body: `${o.organization ? `${o.organization} posted it` : "It's posted"} for ${o.season}, the year you fit.`, opportunityId: o.id });
  }
}

/** Reads the actual posting for the strongest candidates, so eligibility and dates rest on the source. */
async function enrich(ctx: Ctx) {
  const { db } = ctx;
  const rows = all(db, "SELECT * FROM discoveries WHERE state='new' AND enriched_at IS NULL AND score>0 AND category<>'reu' OR (state='new' AND enriched_at IS NULL AND url LIKE '%mathprograms.org%') ORDER BY score DESC LIMIT 120");
  const ats = rows.filter((r) => atsRef(r.url)?.board).slice(0, ENRICH_PER_RUN), math = rows.filter((r) => /mathprograms\.org/.test(r.url)).slice(0, 8);
  const pages = rows.filter((r) => !atsRef(r.url) && !/mathprograms\.org/.test(r.url)).slice(0, 8);
  const apply = (r: Row, f: Facts | null) => {
    if (!f || (f.text.length < 2500 && /(upgrade|update) your browser|enable javascript|verify you are (a )?human|access denied/i.test(f.text))) return patch(db, "discoveries", r.id, { enriched_at: iso(ctx) });
    const dl = f.dates.find((d) => d.type === "deadline" && d.precision === "day");
    patch(db, "discoveries", r.id, {
      enriched_at: iso(ctx), checked_at: iso(ctx), 
      // A short summary from a list often states who can apply more clearly than the page, so it stays on top.
      description: [r.description.length < 1500 && !f.text.includes(r.description.slice(0, 60)) ? r.description : "", f.text].filter(Boolean).join("\n\n").slice(0, 12_000), compensation: r.compensation || clean(f.compensation, 200), availability: f.availability ?? r.availability,
      ...(dl && !r.deadline_confirmed ? { deadline: dl.date, deadline_confirmed: /job board/.test(dl.evidence) ? 1 : 0 } : {}),
    });
  };
  const queue = [...ats];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) try { const f = await factsFromAts(ctx, atsRef(r.url)!); apply(r, f && (await addAi(ctx, f))); } catch { apply(r, null); }
  }));
  for (const r of pages) try {
    if (await allowedByRobots(ctx, r.url)) { const res = await ctx.fetch(r.url), f = factsFromHtml(res.body, res.url); apply(r, f.text.length > 400 ? await addAi(ctx, f) : null); } else apply(r, null);
  } catch { apply(r, null); }
  for (const r of math) try {
    await ctx.sleep(5000); // the crawl delay this site asks for
    apply(r, factsFromHtml((await ctx.fetch(r.url)).body, r.url));
  } catch { apply(r, null); }
}

// ---------- watched listings ----------

const fingerprint = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function checkWatched(ctx: Ctx) {
  const { db } = ctx;
  for (const o of all(db, "SELECT * FROM opportunities WHERE archived_at IS NULL AND url IS NOT NULL AND (watch=1 OR status='watching') ORDER BY watch_checked_at LIMIT 60")) {
    const done = (row: Row) => patch(db, "opportunities", o.id, { watch_checked_at: iso(ctx), watch_error: null, ...row });
    try {
      const ref = atsRef(o.url);
      let text: string;
      if (ref?.board) { const f = await factsFromAts(ctx, ref); if (!f) { listingClosed(ctx, o.id, "The employer's job board no longer lists it"); done({}); continue; } text = f.text; }
      else {
        if (!(await allowedByRobots(ctx, o.url))) { done({ watch_error: "This site asks automated readers not to visit. Check it by hand." }); continue; }
        text = fromHtml((await ctx.fetch(o.url)).body);
      }
      const hash = await fingerprint(text.replace(/\d{1,2}:\d\d(:\d\d)?|\s+/g, " "));
      if (o.watch_hash && o.watch_hash !== hash) {
        const open = /\b(applications? (are |is )?(now |currently )?open|now accepting applications|apply now)\b/i.test(text) && !/\bapplications? (are |is )?(now |currently )?closed\b/i.test(text);
        notify(ctx, { key: `watch:${o.id}:${hash.slice(0, 12)}`, kind: "change", title: open ? `${o.title} may be open now` : `${o.title}'s page changed`, body: open ? "The page now mentions open applications." : "Take a look to see what's different.", opportunityId: o.id });
        log(ctx, o.id, "watch", open ? "Page now mentions open applications" : "Page changed", "discovery");
      }
      done({ watch_hash: hash });
    } catch (e) {
      const m = (e as Error).message;
      if (atsRef(o.url)?.board && /\(404\)/.test(m)) { listingClosed(ctx, o.id, "The employer's job board no longer lists it"); done({}); }
      else done({ watch_error: clean(m, 200) });
    }
  }
}

// ---------- presenting ----------

/** Where something on your list stands, for the colored boxes in Discover. */
function markOf(ctx: Ctx, oppId: string): Match["mark"] {
  const o = one(ctx.db, `SELECT status, (${WAITING}) held FROM opportunities WHERE id=? AND archived_at IS NULL`, oppId);
  return !o ? undefined : o.status === "skipped" ? "done" : isSubmitted(o.status) ? "applied" : standing(o);
}
const standing = (o: Row): Mark => { const g = STATUSES[o.status as Status].group; return o.held ? "later" : g === "closed" ? "done" : isSubmitted(o.status) ? "applied" : g === "preparing" ? "started" : "saved"; };
const like = (word: string) => `%${word.replace(/[\\%_]/g, "\\$&")}%`, searchWords = (q?: string) => (q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
/** What's already on your list under this name, so a search in Discover answers "did I do this one?". */
function mineLike(ctx: Ctx, words: string[]): { items: Mine[]; total: number } {
  const rows = all(ctx.db, `SELECT id, title, organization, season, status, applied_on, (${WAITING}) held FROM opportunities WHERE archived_at IS NULL${" AND lower(title||' '||organization||' '||lab||' '||professor) LIKE ? ESCAPE '\\'".repeat(words.length)} ORDER BY updated_at DESC`, ...words.map(like));
  const order: Mark[] = ["applied", "started", "saved", "later", "done"], items = rows.map((o): Mine => { const mark = standing(o), s = o.status as Status; return { id: o.id, title: o.title, organization: o.organization, season: o.season, mark, label: mark === "saved" ? "Saved" : mark === "started" ? "Started" : mark === "later" ? "Reminder set" : STATUSES[s].label, appliedOn: o.applied_on }; });
  return { items: items.sort((a, b) => order.indexOf(a.mark) - order.indexOf(b.mark)).slice(0, 5), total: items.length };
}
/** When your last visit ended. Without one the past day counts, and on a tracker's first day nothing is called new. */
function lastVisit(ctx: Ctx, raw?: string): string | null {
  const t = /^20\d\d-\d\d-\d\dT[\d:.]+Z$/.test(raw ?? "") ? raw! : new Date(ctx.now().getTime() - 864e5).toISOString();
  return one(ctx.db, "SELECT 1 FROM discoveries WHERE first_seen_at<=? LIMIT 1", t) ? t : null;
}
export function toMatch(ctx: Ctx, r: Row, p: Profile, day: string, since: string | null = null): Match {
  const notes: string[] = JSON.parse(r.eligibility_notes), checks: string[] = [...JSON.parse(r.eligibility_checks)];
  const deadline = r.deadline ? { date: r.deadline as string, confirmed: !!r.deadline_confirmed } : null;
  if (deadline && !deadline.confirmed) checks.push("Deadline isn't confirmed");
  if (!deadline && r.availability !== "rolling") checks.push(r.availability === "unknown" ? "No application dates listed" : "No deadline listed");
  const src = one(ctx.db, "SELECT s.label, s.kind, ds.url FROM discovery_sources ds JOIN sources s ON s.id=ds.source_id WHERE ds.discovery_id=? ORDER BY s.kind='simplify' LIMIT 1", r.id);
  const { reason, step } = r.fits ? sooner(r, notes) : explain({ category: r.category, title: r.title, description: r.description, postedAt: r.posted_at, availability: r.availability, deadline, notes, checks, hits: fitRow(r, p, day).hits, season: r.season, audience: r.audience, traits: JSON.parse(r.traits), standing: r.standing }, p, day);
  let similarTo = null;
  if (r.similar_id) {
    const [kind, id] = r.similar_id.split(/:(.*)/), row = one(ctx.db, `SELECT id,title FROM ${kind === "opp" ? "opportunities" : "discoveries"} WHERE id=?`, id);
    if (row) similarTo = { id: kind === "opp" ? row.id : "", title: row.title, mark: kind === "opp" ? markOf(ctx, row.id) : undefined };
  }
  return {
    id: r.id, from: "discovery", opportunityId: r.opportunity_id, title: r.title, organization: r.organization, category: r.category, season: r.season, url: r.url, location: r.location, compensation: r.compensation,
    state: r.eligibility === "eligible" && (deadline?.confirmed || r.availability === "rolling" || (!deadline && r.availability === "open" && /greenhouse|lever|ashby/.test(src?.kind ?? ""))) ? "confirmed" : "check_first",
    eligibility: r.eligibility, deadline, availability: r.availability, reason, step, checks, source: src?.label ?? "A source you removed", evidenceUrl: r.url, checkedAt: r.checked_at, postedAt: r.posted_at,
    audience: r.audience, traits: JSON.parse(r.traits), isNew: !!since && r.first_seen_at > since, similarTo, ...(r.fits && { early: { season: r.fits, back: backFor(r.fits), now: backFor(r.fits) <= day }, closed: r.state === "gone" || r.availability === "closed" || (!!r.deadline && r.deadline < day) }), mark: r.state === "saved" && r.opportunity_id ? markOf(ctx, r.opportunity_id) : undefined, weak: r.weak, more: r.rn === PER_ORG && r.org_n > PER_ORG ? r.org_n - PER_ORG : 0,
  };
}
/** Why you're too early, then what makes it worth waiting for. */
function sooner(r: Row, notes: string[]) {
  const traits = JSON.parse(r.traits), help = helpText(traits), what = traits.includes("startup") ? (r.standing ? "Well-known startup" : "Startup") : r.standing === 2 ? "Well-known name" : "";
  return { reason: [tooSoonFor(notes), what ? what + (help ? ` that ${help}` : "") : help && help[0]!.toUpperCase() + help.slice(1)].filter(Boolean).map((x) => `${x}.`).join(" "), step: "" };
}
function explain(d: { category: Category; title: string; description: string; postedAt: string | null; availability: string; deadline: { date: string; confirmed: boolean } | null; notes: string[]; checks: string[]; hits: string[]; season: string } & Signals, p: Profile, day: string) {
  const early = !p.year || p.year === "first-year" || p.year === "sophomore", mine = d.notes.find((n) => /^(Open to|Your grad)/.test(n)), generic = !mine && d.notes[0]?.startsWith("Listed for bachelor");
  const aimed = !early ? "" : d.audience === "under" ? "Made for first- and second-years" : d.audience === "soph" ? "Made for sophomores" : "", saved = d.notes.some((n) => /^You |^Already/.test(n)), help = helpText(d.traits);
  const lead = [aimed && !saved ? "" : mine ?? (generic ? undefined : d.notes[0]), aimed].filter(Boolean) as string[];
  const what = d.traits.includes("startup") ? (d.standing ? "Well-known startup" : "Startup") : d.standing === 2 ? "Well-known name" : "";
  const parts: string[] = [...lead];
  if (what || help) parts.push(what ? what + (help ? ` that ${help}` : "") : help[0]!.toUpperCase() + help.slice(1));
  if (parts.length > 2) { /* enough said */ }
  else if (d.hits.length) parts.push(`Matches ${d.hits.slice(0, 2).join(" and ")} from your profile`);
  else if ((p.topics[d.category] ?? 0) >= 2 && !(what && d.category === "startup")) parts.push(`Fits your ${CATEGORIES[d.category].replace(/^(?!AI|REU)[A-Z]/, (c) => c.toLowerCase())} topic`);
  const needsLetter = /\b(letters? of (recommendation|reference)|reference letters?|recommendation letters?)\b/i.test(d.description);
  if (needsLetter) parts.push("Requires a reference");
  else if (d.availability === "rolling") parts.push("Reviews on a rolling basis");
  else if (d.postedAt && parts.length < 3) { const n = daysBetween(d.postedAt, day); if (n <= 14) parts.push(n <= 0 ? "Posted today" : `Posted ${n} ${n === 1 ? "day" : "days"} ago`); }
  const reason = `${(parts.length ? parts : [`Listed under ${CATEGORIES[d.category]}`]).join(". ")}.`;
  const left = d.deadline ? daysBetween(day, d.deadline.date) : null;
  const step = needsLetter ? "Ask for a reference this week." : left !== null && left <= 14 ? "Apply this week." : d.checks.some((c) => /class|graduation|graduate|citizen|sponsor|Mentions|who can apply/i.test(c)) ? "Check the eligibility section first." : d.checks.some((c) => /dates|Deadline isn't/i.test(c)) ? "Confirm the dates on the site." : "Read the posting and shortlist it.";
  return { reason: reason.replace(/\.\.$/, "."), step };
}

const PER_ORG = 3, SOON = 21;
export interface DiscoverQuery {
  view?: string; category?: string; state?: string; sort?: string; offset?: number; limit?: number; q?: string; audience?: string; area?: string;
  /** Listings you just saved or applied to, which keep their place until you leave. */ keep?: string;
  /** "1" for only the ones with a deadline in the next three weeks. */ soon?: string;
  /** When your last visit ended, and "1" for only what was found after it. */ since?: string; fresh?: string;
}
/** The listings behind one view of Discover, as SQL. Every count and page comes from here, so they always agree. */
function discoverFrom(ctx: Ctx, q: DiscoverQuery, view: "picks" | "all" | "early", only: { soon?: boolean; since?: string | null } = {}) {
  const day = today(ctx), early = view === "early", state = q.state === "dismissed" ? "dismissed" : q.state === "snoozed" ? "snoozed" : "new";
  const held = state === "new" ? [...new Set((q.keep ?? "").split(",").filter((x) => /^[\w-]{1,64}$/.test(x)))].slice(0, 300) : [];
  const waiting = early ? TOO_EARLY : [`state='${state}'`, ...(state === "dismissed" ? [] : ["score>-100"]), ...(view === "picks" ? [`weak='' AND score>=${PICK_SCORE} AND eligibility<>'ineligible' AND COALESCE(similar_id,'') NOT LIKE 'opp:%'`] : [])].join(" AND ");
  const where = [held.length ? `((${waiting}) OR (state='saved' AND fits${early ? "<>" : "="}'' AND id IN (${held.map(() => "?").join(",")}) AND EXISTS (SELECT 1 FROM opportunities o WHERE o.id=opportunity_id AND o.archived_at IS NULL)))` : waiting], args: unknown[] = [...held];
  if (q.category) { where.push(q.category === "startup" ? `(category=? OR ${STARTUP})` : "category=?"); args.push(q.category); }
  where.push(...signalSql(early ? { area: q.area } : q)); // these are for a year you aren't in yet
  for (const w of searchWords(q.q)) { where.push("lower(title||' '||organization) LIKE ? ESCAPE '\\'"); args.push(like(w)); }
  if (only.soon) { where.push("deadline BETWEEN ? AND ?"); args.push(day, addDays(day, SOON)); }
  if (only.since) { where.push("first_seen_at>?"); args.push(only.since); }
  const w = where.join(" AND "), who = "COALESCE(NULLIF(org_key,''), id)", fold = view !== "all";
  // Best picks and Too early show a job once, even when the employer posted it for several cities.
  const set = fold ? `(SELECT * FROM (SELECT *, rowid pos, ROW_NUMBER() OVER (PARTITION BY ${who}, role_key ORDER BY state='saved' DESC, score DESC, rowid) twin FROM discoveries WHERE ${w}) WHERE twin=1)` : `(SELECT *, rowid pos FROM discoveries WHERE ${w})`;
  const from = `(SELECT *, ROW_NUMBER() OVER (PARTITION BY ${who} ORDER BY score DESC, pos) rn, COUNT(*) OVER (PARTITION BY ${who}) org_n FROM ${set})${fold ? ` WHERE rn<=${PER_ORG}` : ""}`;
  const count = () => one(ctx.db, `SELECT COUNT(*) n, COALESCE(SUM(state='saved'),0) kept FROM ${fold ? from : `discoveries WHERE ${w}`}`, ...args)! as { n: number; kept: number };
  return { from, args, where: w, count, state };
}
const viewOf = (q: DiscoverQuery) => (q.view === "early" ? "early" : q.view === "picks" && (q.state || "new") === "new" ? "picks" : "all");
const BY_YEAR = "substr(fits,-4), instr('WiSpSuFa', substr(fits,1,2)), score DESC, id";

/** `view: "picks"` keeps only realistic, strong listings that aren't on your list yet, a few per company. "early" holds good ones for a later year. Everything else is one tap away. */
export function discoverList(ctx: Ctx, q: DiscoverQuery) {
  const { db } = ctx, p = getSettings(db).profile, day = today(ctx), view = viewOf(q), since = lastVisit(ctx, q.since), early = view === "early", words = searchWords(q.q);
  const f = discoverFrom(ctx, q, view, early ? {} : { soon: q.soon === "1", since: q.fresh === "1" ? since ?? "9999" : null }), here = early ? "all" : view, live = f.state === "new";
  const order = early ? BY_YEAR : q.sort === "new" ? "first_seen_at DESC, score DESC" : q.sort === "deadline" || q.soon === "1" ? "deadline IS NULL, deadline, score DESC" : "score - 7 * MIN(rn - 1, 8) DESC, first_seen_at DESC, id";
  const rows = all(db, `SELECT * FROM ${f.from} ORDER BY ${order} LIMIT ? OFFSET ?`, ...f.args, Math.min(q.limit || 20, 1000), q.offset || 0), n = f.count();
  const all_ = discoverFrom(ctx, { view: q.view, audience: q.audience, area: q.area }, view), counts = Object.fromEntries(all(db, `SELECT category, COUNT(*) n FROM discoveries WHERE ${all_.where} GROUP BY category`, ...all_.args).map((r) => [r.category, r.n]));
  const startups = one(db, `SELECT COUNT(*) n FROM discoveries WHERE ${all_.where} AND (category='startup' OR ${STARTUP})`, ...all_.args)!.n;
  if (startups) counts.startup = startups;
  return {
    items: rows.map((r) => toMatch(ctx, r, p, day, since)), total: n.n, kept: live ? n.kept : 0, counts, since, view, year: p.year,
    soon: live ? discoverFrom(ctx, { ...q, keep: "" }, here, { soon: true }).count().n : 0, fresh: live && since ? discoverFrom(ctx, { ...q, keep: "" }, here, { since }).count().n : 0,
    early: live ? discoverFrom(ctx, { ...q, keep: "" }, "early").count().n : 0, ...(words.length && live && { mine: mineLike(ctx, words) }),
  };
}

/** Strong options from both Discover and your library. Known mismatches never appear, and unknowns say what to check. */
export function worthApplying(ctx: Ctx, limit = 5, queue = false): Match[] {
  const { db } = ctx, p = getSettings(db).profile, day = today(ctx), out: { m: Match; s: number }[] = [];
  for (const r of all(db, "SELECT * FROM discoveries WHERE state='new' AND opportunity_id IS NULL AND eligibility<>'ineligible' AND availability<>'closed' AND weak='' AND COALESCE(similar_id,'') NOT LIKE 'opp:%' AND (deadline IS NULL OR deadline>=?) AND score>=20 ORDER BY score DESC LIMIT 200", day)) {
    if (seasonPast(r.season, day)) continue;
    const m = toMatch(ctx, r, p, day);
    out.push({ m, s: r.score + (m.state === "confirmed" ? 10 : 0) - (r.similar_id ? 20 : 0) });
  }
  const lib = loadItems(ctx, "archived_at IS NULL AND status IN ('saved','watching','interested','planning') AND eligibility_state<>'ineligible' AND availability<>'closed' AND (snoozed_until IS NULL OR snoozed_until<=?)", [day]);
  for (const i of lib) {
    if (i.type === "outreach" || i.lane !== "apply" || seasonPast(i.season, day)) continue;
    const dl = i.nextDate?.type === "deadline" ? i.nextDate : null;
    const deadline = dl ? { date: dl.date, confirmed: dl.confirmed } : null;
    const passed = one(db, "SELECT 1 FROM events WHERE opportunity_id=? AND type='deadline' AND done_at IS NULL AND date<? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.opportunity_id=events.opportunity_id AND e.type='deadline' AND e.date>=?)", i.id, day, day);
    const opens = one(db, "SELECT 1 FROM events WHERE opportunity_id=? AND type='opening' AND done_at IS NULL AND date>?", i.id, day);
    if (passed || opens) continue;
    const { score, hits } = fit({ title: i.title, organization: i.organization, category: i.category, season: i.season, location: "", description: "", eligibility: i.eligibilityState, deadline: deadline?.date ?? null, availability: i.availability, postedAt: null, compensation: "", audience: i.audience, traits: i.traits, standing: i.standing as 0 }, p, day);
    const s = score + (i.priority === "starred" ? 22 : i.priority === "low" ? -20 : 0) + (i.status === "saved" ? 2 : 8);
    if (s < 20 && !queue) continue;
    const checks = [...(i.eligibilityState === "eligible" ? [] : ["Eligibility isn't confirmed"]), ...(deadline?.confirmed || i.availability === "rolling" ? [] : [deadline ? "Deadline isn't confirmed" : "No deadline recorded"])];
    const x = explain({ category: i.category, title: i.title, description: "", postedAt: null, availability: i.availability, deadline, notes: [i.priority === "starred" ? "You starred this" : "Already on your list"], checks, hits, season: i.season, audience: i.audience, traits: i.traits, standing: i.standing as 0 }, p, day);
    const soon = deadline ? daysBetween(day, deadline.date) : 99;
    out.push({ s: s + (queue && soon <= 21 ? 120 - soon : 0), m: { id: i.id, from: "library", opportunityId: i.id, title: i.title, organization: i.organization, category: i.category, season: i.season, url: i.applyUrl ?? i.url ?? "", location: i.location, compensation: i.compensation, state: checks.length ? "check_first" : "confirmed", eligibility: i.eligibilityState, deadline, availability: i.availability, reason: x.reason, step: checks.length ? "Check the details, then start." : "Start the application.", checks, source: "Your library", audience: i.audience, traits: i.traits, evidenceUrl: i.url ?? "", checkedAt: i.updatedAt, postedAt: null } });
  }
  const orgs = new Set<string>(), cats = new Map<string, number>(), picked: Match[] = [], ranked = out.sort((a, b) => b.s - a.s);
  if (queue) { // everything on your list that's open, then strong finds, at most two per company
    const n = new Map<string, number>();
    return ranked.filter(({ m, s }) => { const o = orgKey(m.organization) || m.id, k = n.get(o) ?? 0; if (m.from === "discovery" && (s < PICK_SCORE || k >= 2)) return false; n.set(o, k + 1); return true; })
      .slice(0, limit).map(({ m }) => ({ ...m, about: aboutOf(ctx, m) }));
  }
  for (const { m } of ranked) {
    const o = orgKey(m.organization) || m.id;
    if (orgs.has(o) || (cats.get(m.category) ?? 0) >= Math.max(2, Math.ceil(limit / 3))) continue; // keep the shortlist varied
    orgs.add(o); cats.set(m.category, (cats.get(m.category) ?? 0) + 1); picked.push(m);
    if (picked.length === limit) break;
  }
  // A startup always gets a look when one is good enough. They have the fewest applicants and the most room for interns.
  const startup = (p.topics.startup ?? 0) && !picked.some((m) => m.traits.includes("startup")) && ranked.find(({ m }) => m.traits.includes("startup"))?.m;
  if (startup) picked.splice(Math.min(picked.length, limit - 1), 1, startup);
  return picked;
}

const ROLE_PART = /(?:^|\n)[ \t]*(?:about (?:the|this) (?:role|job|internship|position|program|team|opportunity)|the role|what (?:you(?:[’']ll| will)|you) (?:do|be doing|work on)|responsibilities|in this role|job description|role overview|your role|overview)\b[^\n]{0,40}\n+/i;
/** The part of a posting that describes the work, not the paragraph about the company that most postings open with. */
function aboutOf(ctx: Ctx, m: Match): string {
  const r = m.from === "library" ? one(ctx.db, "SELECT summary, notes, eligibility FROM opportunities WHERE id=?", m.id) : one(ctx.db, "SELECT description FROM discoveries WHERE id=?", m.id);
  const full = m.from === "library" ? [r?.summary, r?.eligibility && `Who can apply: ${r.eligibility}`, r?.notes].filter(Boolean).join("\n") : (r?.description ?? "") as string, at = full.match(ROLE_PART);
  const text = (at ? full.slice(at.index! + at[0].length) : full).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  if (text.length <= 620) return text;
  const cut = text.slice(0, 620), end = Math.max(cut.lastIndexOf(". ") + 1, cut.lastIndexOf("\n"));
  return `${cut.slice(0, end > 300 ? end : cut.lastIndexOf(" ")).trim()}…`;
}

const STARTUP = "EXISTS (SELECT 1 FROM json_each(traits) WHERE value='startup')";

// ---------- acting ----------

export function actOnDiscovery(ctx: Ctx, id: string, action: string, until?: string) {
  const { db } = ctx, d = one(db, "SELECT * FROM discoveries WHERE id=?", id);
  if (!d) throw new UserError("That listing is no longer available.", 404);
  if (action === "dismiss" || action === "not_relevant") return withUndo(ctx, "Dismissed", { discoveries: [id] }, () => { patch(db, "discoveries", id, { state: "dismissed", feedback: action === "not_relevant" ? "not_relevant" : "" }); });
  if (action === "hide_org") {
    const ids = all(db, "SELECT id FROM discoveries WHERE org_key=? AND state IN ('new','snoozed')", d.org_key).map((r) => r.id as string);
    return withUndo(ctx, `Hid ${d.organization}`, { discoveries: ids }, () => { for (const x of ids) patch(db, "discoveries", x, { state: "dismissed", feedback: "hide_org" }); });
  }
  if (action === "snooze") {
    if (!isDate(until)) throw new UserError("Pick a date to bring it back.");
    return withUndo(ctx, "Snoozed", { discoveries: [id] }, () => { patch(db, "discoveries", id, { state: "snoozed", snoozed_until: until }); });
  }
  if (action === "restore") { // bringing back one listing from a hidden company brings the company back
    const ids = d.feedback === "hide_org" ? all(db, "SELECT id FROM discoveries WHERE org_key=? AND feedback='hide_org'", d.org_key).map((r) => r.id as string) : [id];
    return withUndo(ctx, "Restored", { discoveries: ids }, () => { for (const x of ids) patch(db, "discoveries", x, { state: d.fits && !one(db, "SELECT 1 FROM discovery_sources WHERE discovery_id=?", x) ? "gone" : "new", feedback: "", snoozed_until: null }); });
  }
  if (action === "later") {
    if (!d.fits || d.opportunity_id) throw new UserError("That listing isn't waiting on your class year.");
    const r = holdForLater(ctx, d);
    return { ...r, opportunityId: r.created[0]! };
  }
  const status = ({ save: "saved", shortlist: "interested", start: "applying", applied: "applied" } as const)[action as "save"];
  if (!status) throw new UserError("That action isn't available.");
  // You may have added it by hand since it was found, so look again before creating anything.
  const lib = d.opportunity_id ? one(db, "SELECT * FROM opportunities WHERE id=?", d.opportunity_id) : findMatch(db, "opportunities", { title: d.title, organization: d.organization, season: d.season, url: d.url }).row;
  const same = lib && (d.opportunity_id || findMatch(db, "opportunities", { title: d.title, organization: d.organization, season: d.season, url: d.url }).kind === "same") ? lib : null;
  const label = { save: "Saved", shortlist: "Shortlisted", start: "Started application", applied: "Marked as applied" }[action as "save"]!, sent = action === "applied" ? { appliedOn: today(ctx) } : {};
  let oppId = same?.id as string | undefined;
  const twins = all(db, "SELECT id FROM discoveries WHERE org_key=? AND org_key<>'' AND role_key=? AND id<>? AND state='new'", d.org_key, d.role_key, id).map((r) => r.id as string);
  const res = withUndo(ctx, label, { discoveries: [id, ...twins], opps: same ? [same.id] : [] }, () => {
    const created: string[] = [];
    if (!oppId) {
      oppId = createOpp(ctx, { title: d.title, organization: d.organization, category: d.category, type: d.type, season: d.season, url: d.url, location: d.location, compensation: d.compensation, availability: d.availability, eligibilityState: d.eligibility, eligibility: [...JSON.parse(d.eligibility_notes), ...JSON.parse(d.eligibility_checks)].join(". "), status, ...sent }, "discovery", false);
      created.push(oppId);
      for (const f of ["title", "organization", "season", "location", "availability", "eligibility"]) setMeta(ctx, oppId, f, { source: "discovery", confirmed: false, sourceUrl: d.url });
      if (d.deadline) saveEvent(ctx, oppId, { type: "deadline", date: d.deadline, confirmed: !!d.deadline_confirmed, source: "discovery" });
    } else if (!isSubmitted(same!.status) && same!.status !== status && action !== "save") setStatus(ctx, oppId, status, sent);
    patch(db, "discoveries", id, { state: "saved", opportunity_id: oppId, feedback: "liked" });
    refreshSignals(ctx, oppId); relink(ctx, twins);
    return { created };
  });
  return { ...res, opportunityId: oppId };
}
export const inDays = (ctx: Ctx, n: number) => addDays(today(ctx), n);
