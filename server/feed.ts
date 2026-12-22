// Collects listings once a day for the browser version, which can't read other sites itself.
// Runs on GitHub (scripts/collect.ts) with no profile and no personal data. Everything it writes is public.
import { createHash } from "node:crypto";
import { iso, today, type Ctx } from "./context.ts";
import { DEFAULT_SOURCES, fit } from "./discovery.ts";
import { ADAPTERS, type RawItem } from "./sources/index.ts";
import { allowedByRobots } from "./sources/robots.ts";
import { factsFromAts, factsFromHtml, payIn, type Facts } from "./extract.ts";
import { excerpt } from "./excerpt.ts";
import { atsRef, seasonPast } from "./normalize.ts";
import { DEFAULTS } from "./settings.ts";
import { signalsOf } from "./signals.ts";
import { clean } from "./text.ts";

export interface FeedSource { kind: string; label: string; config: Record<string, string>; complete: boolean; checkedAt: string | null; error: string | null; items: RawItem[] }
export interface Feed { v: 1; builtAt: string; sources: FeedSource[] }
export interface Limits { boards: number; pages: number; slow: number; minutes: number }

const key = (kind: string, config: Record<string, string>) => `${kind}:${config.board ?? config.url ?? ""}`;
const BLOCKED = /(upgrade|update) your browser|enable javascript|verify you are (a )?human|access denied/i;
/** What reading the posting itself adds to a listing. The words stay short; the link leads to the rest. */
function withFacts(i: RawItem, f: Facts | null, at: string): RawItem {
  if (!f || (f.text.length < 2500 && BLOCKED.test(f.text))) return { ...i, readAt: at };
  const due = f.dates.find((d) => d.type === "deadline" && d.precision === "day"), said = (i.description ?? "").trim(), text = excerpt(f.text);
  return { ...i, readAt: at, description: [said.length < 800 && !f.text.includes(said.slice(0, 60)) ? said : "", text].filter(Boolean).join("\n"), compensation: i.compensation || clean(f.compensation, 160), availability: f.availability ?? i.availability,
    ...(due && !i.deadlineConfirmed && { deadline: due.date, deadlineConfirmed: /job board/.test(due.evidence) }) };
}
const tidy = (i: RawItem) => Object.fromEntries(Object.entries(i).filter(([k, v]) => k === "season" || k === "organization" || v !== undefined && v !== "" && v !== false && !(Array.isArray(v) && !v.length))) as unknown as RawItem;

export async function collect(ctx: Ctx, before: Feed | null, max: Limits, say: (s: string) => void = () => {}): Promise<Feed> {
  const day = today(ctx), stop = Date.now() + max.minutes * 60_000, was = new Map((before?.sources ?? []).map((s) => [key(s.kind, s.config), s]));
  // Many links point into the same Ashby board, and each answer holds the whole board.
  const boards = new Map<string, ReturnType<Ctx["fetch"]>>(), full = new Map<string, string>();
  const reader: Ctx = { ...ctx, fetch: (url, o) => { if (!url.startsWith("https://api.ashbyhq.com/")) return ctx.fetch(url, o); if (!boards.has(url)) boards.set(url, ctx.fetch(url, { ...o, maxBytes: 30_000_000, timeoutMs: 45_000 })); return boards.get(url)!; } };

  const out: FeedSource[] = [], queue = DEFAULT_SOURCES.map((s, n) => ({ s, n }));
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) {
      const { s, n } = x, old = was.get(key(s.kind, s.config)), base = { kind: s.kind, label: s.label, config: s.config };
      try {
        const r = await ADAPTERS[s.kind]!.fetch(reader, { ...s.config, label: s.label }, DEFAULTS.profile), seen = new Map((old?.items ?? []).map((i) => [i.externalId, i])), board = ["greenhouse", "lever", "ashby"].includes(s.kind);
        const items = r.items.filter((i) => !seasonPast(i.season, day) && !(i.deadline && i.deadline < day)).map((i): RawItem => {
          const id = createHash("sha256").update(`${key(s.kind, s.config)}|${i.externalId}`).digest("hex").slice(0, 20), prev = seen.get(i.externalId), text = i.description ?? "";
          if (!board) return prev?.readAt && prev.url === i.url ? { ...i, id, ...Object.fromEntries((["description", "compensation", "availability", "deadline", "deadlineConfirmed", "readAt"] as const).filter((k) => prev[k] !== undefined).map((k) => [k, prev[k]])) } : { ...i, id, description: excerpt(text) };
          const ref = atsRef(i.url);
          if (ref) full.set(`${ref.ats}:${ref.id}`, text);
          const next = { ...i, id, description: excerpt(text), compensation: i.compensation || payIn(text) };
          return { ...next, readAt: prev?.readAt && prev.description === next.description ? prev.readAt : iso(ctx) };
        });
        out[n] = { ...base, complete: r.complete, checkedAt: iso(ctx), error: null, items };
      } catch (e) {
        say(`${s.label}: ${(e as Error).message}`);
        out[n] = { ...base, complete: false, checkedAt: old?.checkedAt ?? null, error: clean((e as Error).message, 200), items: (old?.items ?? []).filter((i) => !(i.deadline && i.deadline < day)) }; // yesterday's answer beats an empty one
      }
    }
  }));
  if (out.every((s) => s.error)) throw new Error("No source could be reached, so the published listings were left alone.");

  // Read the postings behind the links, best first, so a limit only ever costs the weakest ones.
  const p = DEFAULTS.profile, todo = out.flatMap((s) => s.items.map((i, n) => ({ s, n, i }))).filter((x) => !x.i.readAt && x.i.category !== "other" && x.s.kind !== "nsf_reu").map((x) => {
    const d = { ...x.i, description: x.i.description ?? "", location: x.i.location ?? "", compensation: x.i.compensation ?? "" };
    return { ...x, score: fit({ ...d, ...signalsOf({ ...d, text: d.description }, day), eligibility: "uncertain", deadline: x.i.deadline ?? null, availability: x.i.availability ?? "unknown", postedAt: x.i.postedAt ?? null }, p, day).score };
  }).sort((a, b) => b.score - a.score);
  const math = (u: string) => /mathprograms\.org/.test(u), ats = todo.filter((x) => atsRef(x.i.url)?.board), slow = todo.filter((x) => math(x.i.url)).slice(0, max.slow), pages = todo.filter((x) => !atsRef(x.i.url) && !math(x.i.url)).slice(0, max.pages);
  const known = ats.filter((x) => { const r = atsRef(x.i.url)!, text = full.get(`${r.ats}:${r.id}`); if (text) x.s.items[x.n] = withFacts(x.i, { text, dates: [], unclear: [], official: true, compensation: payIn(text) }, iso(ctx)); return !text; }).slice(0, max.boards);
  let read = 0;
  const each = async (list: typeof todo, at: number, work: (x: (typeof todo)[number]) => Promise<Facts | null>) => { const q = [...list]; await Promise.all(Array.from({ length: at }, async () => { for (let x = q.shift(); x && Date.now() < stop; x = q.shift()) { let f: Facts | null = null; try { f = await work(x); } catch { /* the link still works for a person */ } x.s.items[x.n] = withFacts(x.i, f, iso(ctx)); if (f) read++; } })); };
  await Promise.all([
    each(known, 5, (x) => factsFromAts(reader, atsRef(x.i.url)!)),
    each(pages, 4, async (x) => { if (!(await allowedByRobots(ctx, x.i.url))) return null; const r = await ctx.fetch(x.i.url), f = factsFromHtml(r.body, r.url); return f.text.length > 400 ? f : null; }),
    each(slow, 1, async (x) => { await ctx.sleep(5000); return factsFromHtml((await ctx.fetch(x.i.url)).body, x.i.url); }), // the crawl delay this site asks for
  ]);
  say(`Read ${read} of ${known.length + pages.length + slow.length} new postings`);
  return { v: 1, builtAt: iso(ctx), sources: out.map((s) => ({ ...s, items: s.items.map(tidy) })) };
}
