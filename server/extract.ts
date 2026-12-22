import * as cheerio from "cheerio";
import { fromHtml } from "./html.ts";
import { iso, type Ctx } from "./context.ts";
import { all, one, patch, type Row } from "./db.ts";
import { getSettings } from "./settings.ts";
import { atsRef, keysFor, normalizeSeason, type AtsRef } from "./normalize.ts";
import { checkEligibility, clean, findDates, guessCategory, parseDate, type FoundDate } from "./text.ts";
import { log, refreshSignals, saveEvent, setMeta } from "./opps.ts";
import type { Availability, Category } from "../shared/model.ts";

export interface Facts {
  title?: string; organization?: string; category?: Category; location?: string; compensation?: string; season?: string; summary?: string;
  eligibility?: string; requirements?: string; applyUrl?: string; availability?: Availability; dates: FoundDate[]; unclear: string[]; text: string; official: boolean;
}

const AMOUNT = /(?:\$|USD\s?)\s?(\d[\d,]*(?:\.\d+)?)(k)?(?:\s?(?:-|–|—|to)\s?\$?\s?(\d[\d,]*(?:\.\d+)?)(k)?)?/gi;
const UNIT = /^[\s.]*(?:USD|CAD)?\s*(?:stipend\s*)?\(?\s*(?:per|\/|an?)\s?(hour|hr|week|month|mo|year|yr|summer|annum)\b/i, UNITS: Record<string, string> = { hr: "hour", mo: "month", yr: "year", annum: "year" };
/** What the job pays. Company funding, perks, and benefits also come with dollar signs, so an amount has to sit next to words about pay. */
export function payIn(text: string): string {
  let best = { s: 0, t: "" };
  for (const m of text.matchAll(AMOUNT)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 60), before = text.slice(Math.max(0, m.index - 90), m.index), near = before.slice(-48);
    if (/^\s?(?:[bm]\b|bn\b|mm\b|million|billion|trillion|\+?\s?(?:in|of) (?:funding|revenue))/i.test(after)) continue;
    if (/\b(housing|reimburs\w*|wellness|laundry|coffee|insurance|parental|fertility|raised|valu(?:ed|ation)|revenue|referral|bonus|meals?|lunch|401|commut\w*|relocation|budget|credits?|gym|phone|travel|books)\b[^.;]*$/i.test(near.split("\n").at(-1)!) || /^[^.\n]{0,26}\b(housing|relocation|wellness|laundry|coffee|meals?|reimburs\w*|lifetime|bonus|insurance|for (?:compute|travel))\b/i.test(after.replace(/^\s*\+.*/, ""))) continue;
    const unit = after.match(UNIT)?.[1]?.toLowerCase(), said = /\b(salary|pay|paid|compensation|hourly|monthly|weekly|annual|rate|stipend|wages?|range|earn|internship)\b/i.test(before) || /^[^.\n]{0,30}\b(stipend|salary|USD)\b/i.test(after);
    if (!unit && !said) continue;
    const n = (v: string | undefined, k: string | undefined) => (v ? +v.replace(/,/g, "") * (k ? 1000 : 1) : 0), low = n(m[1], m[2] ?? m[4]), high = n(m[3], m[4]) || low;
    if (!low || (unit && /hour|hr/.test(unit) && low > 1000)) continue;
    const per = unit ? UNITS[unit] ?? unit : high < 250 ? "hour" : /\bmonthly\b[^.]*$/i.test(before) ? "month" : /\bweekly\b[^.]*$/i.test(before) ? "week" : low >= 30000 ? "year" : "";
    if (!per && low < 1000) continue;
    const f = (v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`, t = `${f(low)}${high > low ? ` to ${f(high)}` : ""}${per ? ` per ${per}` : ""}`, score = (unit ? 2 : 0) + (said ? 2 : 0) + (per ? 1 : 0);
    if (score > best.s) best = { s: score, t };
  }
  return best.t || (/\b(?:unpaid|volunteer) (?:internship|position|role|program)\b|\bthis (?:is an unpaid|internship is unpaid)/i.test(text) ? "Unpaid" : "");
}
const sentence = (text: string, re: RegExp) => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 15 && s.length < 400 && re.test(s)).slice(0, 3).join(" ");

export function factsFromText(text: string): Facts {
  const { dates, unclear } = findDates(text);
  const rolling = /\brolling (basis|admission|application|review)|reviewed on a rolling/i.test(text);
  const closed = /\b(applications? (are |is )?(now |currently )?closed|no longer accepting|position (has been|is) (filled|closed)|new (applications|nominations) are no longer accepted)\b/i.test(text);
  const open = /\b(applications? (are |is )?(now |currently )?open|now accepting applications)\b/i.test(text);
  return {
    dates, unclear, text, official: false,
    availability: closed ? "closed" : rolling ? "rolling" : open ? "open" : undefined,
    eligibility: sentence(text, /\b(eligib|open to|must be (?:enrolled|a |an |currently)|currently (?:enrolled|pursuing)|class year|graduat(?:ing|ion) (?:in|date|between)|citizens?|permanent resident|rising (?:soph|jun|sen))/i) || undefined,
    requirements: sentence(text, /\b(letters? of (?:recommendation|reference)|transcript|cover letter|personal statement|statement of (?:purpose|interest)|résumé|resume)\b/i) || undefined,
    compensation: payIn(text) || text.match(/\b(?:stipends? (?:of|for|provided|included|is|are|to)|(?:paid|receive an?|with an?|generous|competitive) stipend)[^.\n]{0,60}/i)?.[0],
  };
}

export function factsFromHtml(html: string, url: string): Facts {
  const $ = cheerio.load(html);
  const meta = (n: string) => clean($(`meta[property="${n}"],meta[name="${n}"]`).attr("content"), 500) || undefined;
  let ld: any = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const flat = [JSON.parse($(el).text())].flat().flatMap((x: any) => x?.["@graph"] ?? x);
      ld ??= flat.find((x: any) => [x?.["@type"]].flat().includes("JobPosting")) ?? null;
    } catch { /* malformed markup on the page */ }
  });
  const text = fromHtml(ld?.description ? `${ld.description}<br>${html}` : html);
  const f = factsFromText(text);
  const heading = clean($("h1").first().text(), 200), raw = ld?.title ?? meta("og:title") ?? (heading || clean($("title").text(), 200));
  const site = meta("og:site_name");
  f.title = clean(cheerio.load(String(raw ?? "")).text(), 200) || undefined;
  if (f.title && site) f.title = f.title.replace(new RegExp(`\\s*[|–—-]\\s*${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"), "");
  f.organization = clean(ld?.hiringOrganization?.name ?? site, 150) || undefined;
  f.summary = clean(meta("og:description") ?? meta("description"), 400) || undefined;
  f.season = normalizeSeason(`${f.title ?? ""}`.match(/\b(spring|summer|fall|autumn|winter)\b.{0,4}20\d\d/i)?.[0]) || undefined;
  f.category = guessCategory(`${f.title ?? ""} ${f.summary ?? ""}`);
  const place = [ld?.jobLocation].flat()[0]?.address;
  f.location = clean([place?.addressLocality, place?.addressRegion, typeof place?.addressCountry === "string" ? place.addressCountry : place?.addressCountry?.name].filter(Boolean).join(", "), 200) || undefined;
  if (ld?.validThrough) {
    const p = parseDate(String(ld.validThrough));
    if (p?.date && !f.dates.some((d) => d.type === "deadline")) f.dates.push({ type: "deadline", date: p.date, precision: "day", evidence: `The page's job data lists ${p.date} as the last day` });
  }
  const pay = ld?.baseSalary?.value;
  if (pay?.minValue) f.compensation = `$${pay.minValue}${pay.maxValue ? ` to $${pay.maxValue}` : ""}${pay.unitText ? ` per ${String(pay.unitText).toLowerCase()}` : ""}`;
  $("a[href]").each((_, a) => {
    if (f.applyUrl || !/^\s*(apply( now| here| online)?|start application|application (form|portal))\s*$/i.test($(a).text())) return;
    try { const u = new URL($(a).attr("href")!, url); if (/^https?:$/.test(u.protocol)) f.applyUrl = u.href; } catch { /* unusable link */ }
  });
  return f;
}

/** Reads one posting straight from the employer's own job board. */
export async function factsFromAts(ctx: Ctx, ref: AtsRef): Promise<Facts | null> {
  if (ref.ats === "greenhouse") {
    if (!ref.board) return null;
    const j = JSON.parse((await ctx.fetch(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ref.board)}/jobs/${ref.id}`)).body);
    const f = factsFromText(fromHtml(fromHtml(j.content ?? "")));
    if (j.application_deadline) f.dates = [{ type: "deadline", date: String(j.application_deadline).slice(0, 10), precision: "day", evidence: "Deadline set on the employer's job board" }];
    return { ...f, official: true, title: j.title, organization: j.company_name, location: j.location?.name, applyUrl: j.absolute_url, availability: f.availability ?? "open", category: guessCategory(j.title) };
  }
  if (ref.ats === "lever") {
    const j = JSON.parse((await ctx.fetch(`https://api.lever.co/v0/postings/${encodeURIComponent(ref.board)}/${encodeURIComponent(ref.id)}?mode=json`)).body);
    const f = factsFromText([j.descriptionPlain, ...(j.lists ?? []).map((l: any) => `${l.text}\n${fromHtml(l.content)}`), j.additionalPlain].filter(Boolean).join("\n\n"));
    return { ...f, official: true, title: j.text, location: j.categories?.location, applyUrl: j.applyUrl, availability: f.availability ?? "open", category: guessCategory(j.text) };
  }
  const list = JSON.parse((await ctx.fetch(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ref.board)}`, { maxBytes: 30_000_000, timeoutMs: 30_000 })).body);
  const j = (list.jobs ?? []).find((x: any) => x.id === ref.id);
  if (!j) return null;
  const f = factsFromText(j.descriptionPlain ?? "");
  return { ...f, official: true, title: j.title, location: j.location, applyUrl: j.applyUrl, availability: f.availability ?? "open", category: guessCategory(j.title) };
}

export async function readFacts(ctx: Ctx, url: string): Promise<Facts> {
  const ref = atsRef(url);
  if (ref) { try { const f = await factsFromAts(ctx, ref); if (f) return f; } catch { /* fall back to the public page */ } }
  const res = await ctx.fetch(url);
  if (!/html|xml|text\/plain/i.test(res.type)) throw new Error("This link isn't a web page, so there was nothing to read.");
  const f = factsFromHtml(res.body, res.url);
  if (f.text.length < 200 && !f.title) throw new Error("The page didn't include any readable text.");
  return f;
}

/** Optional second pass. Each quoted fact must appear on the page, and dates are parsed by rule from the quote. */
export async function addAi(ctx: Ctx, f: Facts): Promise<Facts> {
  if (!ctx.ai || !getSettings(ctx.db).aiEnabled || f.text.length < 200) return f;
  try {
    const a = await ctx.ai.extract(f.text);
    if (!a) return f;
    const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9$]+/g, " ").trim(), page = flat(f.text);
    const quoted = (s: string | null) => (s && page.includes(flat(s)) ? s : undefined);
    f.title ??= quoted(a.title); f.organization ??= quoted(a.organization); f.location ??= quoted(a.location);
    f.compensation ??= quoted(a.compensation); f.eligibility ??= quoted(a.eligibility); f.requirements ??= quoted(a.requirements);
    f.season ??= normalizeSeason(quoted(a.season)) || undefined; f.summary ??= clean(a.summary, 300) || undefined;
    for (const type of ["deadline", "opening"] as const) {
      const q = quoted(a[type]), p = q ? parseDate(q) : null;
      if (p?.date && !f.dates.some((d) => d.type === type)) f.dates.push({ type, date: p.date, precision: p.precision, evidence: q! });
    }
  } catch { /* the rules-based result still stands */ }
  return f;
}

const FIELDS: [keyof Facts, string][] = [["title", "title"], ["organization", "organization"], ["category", "category"], ["season", "season"], ["location", "location"], ["compensation", "compensation"],
  ["eligibility", "eligibility"], ["requirements", "requirements"], ["summary", "summary"], ["applyUrl", "apply_url"], ["availability", "availability"]];

/** Fills blanks on a saved record. Anything you typed is left alone, and everything filled in stays marked for review. */
export async function extractInto(ctx: Ctx, id: string) {
  const { db } = ctx, start = one(db, "SELECT * FROM opportunities WHERE id=?", id);
  if (!start?.url) return;
  try {
    const f = await addAi(ctx, await readFacts(ctx, start.url));
    db.transaction(() => {
      const o = one(db, "SELECT * FROM opportunities WHERE id=?", id);
      if (!o) return;
      const locked = new Set(all(db, "SELECT field FROM field_meta WHERE opportunity_id=? AND source='user'", id).map((r) => r.field));
      const row: Row = {};
      for (const [k, col] of FIELDS) {
        const v = f[k] as string | undefined, field = col === "apply_url" ? "applyUrl" : col;
        if (!v || locked.has(field)) continue;
        row[col] = v;
        setMeta(ctx, id, field, { source: f.official ? "official" : "extracted", confirmed: f.official && !["eligibility", "requirements", "compensation", "category"].includes(field), sourceUrl: start.url, evidence: ["eligibility", "requirements", "compensation"].includes(field) ? clean(v, 300) : "" });
      }
      const next = { ...o, ...row }, e = checkEligibility(`${f.text}`, [], getSettings(db).profile);
      if (!locked.has("eligibilityState")) { row.eligibility_state = e.state; setMeta(ctx, id, "eligibilityState", { source: "extracted", evidence: [...e.notes, ...e.checks].join(". "), sourceUrl: start.url }); }
      patch(db, "opportunities", id, { ...row, ...keysFor({ title: next.title, organization: next.organization, url: next.url, applyUrl: next.apply_url }), extraction: "done", extraction_error: f.unclear.length ? `Mentions a date without a year: “${clean(f.unclear[0], 160)}”` : null, updated_at: iso(ctx) });
      refreshSignals(ctx, id);
      for (const d of f.dates.slice(0, 4)) {
        if (one(db, "SELECT 1 FROM events WHERE opportunity_id=? AND type=? AND source='user'", id, d.type)) continue;
        saveEvent(ctx, id, { type: d.type, date: d.date, precision: d.precision, confirmed: f.official && /job board/.test(d.evidence), note: "", source: "extracted" });
        setMeta(ctx, id, `event:${d.type}:${d.date}`, { source: "extracted", evidence: d.evidence, sourceUrl: start.url });
      }
      log(ctx, id, "extracted", "Filled in details from the link", "extracted");
    })();
  } catch (e) {
    patch(db, "opportunities", id, { extraction: "failed", extraction_error: (e as Error).message, updated_at: iso(ctx) });
  }
}
