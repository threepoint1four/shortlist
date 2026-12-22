import { strFromU8, unzipSync } from "fflate";
import * as cheerio from "cheerio";
import { AVAILABILITY, CATEGORIES, STATUSES, type Audience, type Availability, type Category, type EventType, type Status } from "../shared/model.ts";
import { iso, today, type Ctx } from "./context.ts";
import { all, insert, newId, one, run } from "./db.ts";
import { findMatch, normalizeSeason, postingKey, roleKey, titleKey } from "./normalize.ts";
import { clean, guessCategory, parseDate } from "./text.ts";
import { createOpp, isUserSet, log, mustGet, saveEvent, setStatus, updateOpp, webUrl, type OppInput } from "./opps.ts";
import { googleGet } from "./google.ts";
import { UserError } from "./settings.ts";
import { isSubmitted } from "./rank.ts";
import { NOT_NEEDED } from "./quiet.ts";

export interface Cell { v: string; link?: string; bool?: boolean }
export interface Table { name: string; rows: Cell[][] }

// ---------- reading files ----------

export function parseCsv(text: string): Cell[][] {
  const rows: Cell[][] = [], src = text.replace(/^\ufeff/, ""), delim = (src.split("\n")[0]!.match(/\t/g)?.length ?? 0) > (src.split("\n")[0]!.match(/,/g)?.length ?? 0) ? "\t" : ",";
  let row: Cell[] = [], cur = "", quoted = false;
  const cell = () => { row.push(toCell(cur)); cur = ""; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) { if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += c; }
    else if (c === '"' && !cur) quoted = true;
    else if (c === delim) cell();
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; cell(); rows.push(row); row = []; }
    else cur += c;
  }
  if (cur || row.length) { cell(); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.v));
}
function toCell(raw: string, link?: string): Cell {
  const f = raw.match(/^=HYPERLINK\(\s*"([^"]+)"\s*[,;]\s*"((?:[^"]|"")*)"\s*\)$/i);
  const v = f ? f[2]!.replace(/""/g, '"') : raw.trim();
  return { v, ...(f ? { link: f[1] } : link ? { link } : {}), ...(/^(true|false)$/i.test(v) ? { bool: /^true$/i.test(v) } : {}) };
}
const serial = (n: number) => new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 864e5).toISOString().slice(0, 10);

export function parseXlsx(buf: Uint8Array): Table[] {
  let total = 0;
  const files = unzipSync(buf, { filter: (f) => { total += f.originalSize; if (total > 60_000_000) throw new UserError("That workbook is too large to import."); return /\.(xml|rels)$/.test(f.name); } });
  const xml = (p: string) => (files[p] ? cheerio.load(strFromU8(files[p]), { xml: true }) : null);
  const wb = xml("xl/workbook.xml"), rels = xml("xl/_rels/workbook.xml.rels");
  if (!wb || !rels) throw new UserError("That file isn't a readable workbook.");
  const ss = xml("xl/sharedStrings.xml"), shared = ss ? ss("si").toArray().map((e) => ss(e).find("t").not("rPh t").text()) : [];
  const st = xml("xl/styles.xml"), custom = new Map<string, string>();
  st?.("numFmt").each((_, e) => { custom.set(st(e).attr("numFmtId")!, st(e).attr("formatCode") ?? ""); });
  const isDateStyle = st ? st("cellXfs > xf").toArray().map((e) => { const id = st(e).attr("numFmtId") ?? "0", code = (custom.get(id) ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, ""); return (+id >= 14 && +id <= 22) || /[dy]/i.test(code); }) : [];
  const target = new Map(rels("Relationship").toArray().map((e) => [rels(e).attr("Id")!, rels(e).attr("Target")!.replace(/^\/?(xl\/)?/, "xl/")]));
  return wb("sheet").toArray().flatMap((s): Table[] => {
    const path = target.get(wb(s).attr("r:id")!), $ = path ? xml(path) : null;
    if (!$ || !path) return [];
    const r$ = xml(path.replace(/([^/]+)$/, "_rels/$1.rels")), ext = new Map(r$?.("Relationship").toArray().map((e) => [r$(e).attr("Id")!, r$(e).attr("Target")!]));
    const links = new Map($("hyperlink").toArray().map((h) => [$(h).attr("ref")!.split(":")[0]!, ext.get($(h).attr("r:id") ?? "") ?? ""]));
    const rows: Cell[][] = [];
    $("sheetData > row").slice(0, 20_000).each((_, r) => {
      const out: Cell[] = [];
      $(r).children("c").each((_, c) => {
        const ref = $(c).attr("r")!, t = $(c).attr("t"), col = [...ref.match(/^[A-Z]+/)![0]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, f = $(c).children("f").text(), raw = $(c).children("v").text();
        let v = t === "s" ? shared[+raw] ?? "" : t === "inlineStr" ? $(c).find("is t").text() : t === "b" ? (raw === "1" ? "TRUE" : "FALSE") : raw;
        if (!t && raw && isDateStyle[+($(c).attr("s") ?? 0)] && Number.isFinite(+raw)) v = serial(+raw);
        const h = f.match(/^HYPERLINK\(\s*"([^"]+)"/i)?.[1];
        out[col] = toCell(v, h ?? (links.get(ref) || undefined));
      });
      const full = Array.from({ length: out.length }, (_, i) => out[i] ?? { v: "" });
      if (full.some((c) => c.v)) rows.push(full);
    });
    return rows.length ? [{ name: wb(s).attr("name") ?? "Sheet", rows }] : [];
  });
}
export async function readGoogleSheet(ctx: Ctx, link: string): Promise<{ name: string; tables: Table[] }> {
  const id = link.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1];
  if (!id) throw new UserError("Paste a Google Sheets link.");
  const get = await googleGet(ctx, "sheets");
  const d = await get(`https://sheets.googleapis.com/v4/spreadsheets/${id}?${new URLSearchParams({ includeGridData: "true", fields: "properties.title,sheets(properties.title,data.rowData.values(formattedValue,effectiveValue,hyperlink,effectiveFormat.numberFormat.type))" })}`);
  if (!d) throw new UserError("That spreadsheet wasn't found.");
  return { name: d.properties.title, tables: d.sheets.map((s: any) => ({ name: s.properties.title, rows: (s.data?.[0]?.rowData ?? []).map((r: any) => (r.values ?? []).map((c: any): Cell => {
    const date = /DATE/.test(c.effectiveFormat?.numberFormat?.type ?? "") && typeof c.effectiveValue?.numberValue === "number";
    return toCell(date ? serial(c.effectiveValue.numberValue) : typeof c.effectiveValue?.boolValue === "boolean" ? String(c.effectiveValue.boolValue).toUpperCase() : c.formattedValue ?? "", c.hyperlink);
  })).filter((r: Cell[]) => r.some((c) => c.v)) })).filter((t: Table) => t.rows.length) };
}

// ---------- mapping ----------

export const FIELDS = {
  title: "Name", organization: "Organization", category: "Category", link: "Link", applyLink: "Application link", audience: "For first-years only", summary: "About", applied: "Applied checkbox", appliedOn: "Date applied", status: "Status", deadline: "Deadline", opening: "Opening date",
  recommendation: "Recommendation due", interview: "Interview date", season: "Season", priority: "Priority", pay: "Pay", eligibility: "Eligibility", location: "Location", notes: "Notes", date: "Event date", eventType: "Event type", ignore: "Don't import",
} as const;
export type Field = keyof typeof FIELDS;
const GUESS: [Field, RegExp][] = [
  ["audience", /\b(freshm[ae]n|first[- ]?years?|underclass\w*)\b/i], ["applyLink", /^(apply|application) ?(link|url|here|page|portal)$/i], ["summary", /^(what it is|what is it|about|summary|overview)\b/i],
  ["appliedOn", /(date|when).*(applied|submitted)|(applied|submitted).*(date|on)\b/i], ["applied", /^(applied|submitted|done|app(lied)?\s*\?|applied\s*[?✓✔]*)$/i], ["recommendation", /(rec|recommendation|reference|letter).*(due|deadline)/i], ["interview", /interview/i],
  ["deadline", /deadline|due|close[sd]?\b|apply by/i], ["opening", /\bopen(s|ing|ed)?\b|release/i], ["eventType", /^(type of (date|event)|event type|date type|action)$/i], ["date", /^(date|day|when)$/i],
  ["link", /link|url|website|portal|\bpage$/i], ["status", /status|stage|progress|availability/i], ["season", /season|term|cycle|semester/i], ["priority", /priority|star|rank|interest level/i], ["pay", /pay|salary|stipend|compensation|\$/i],
  ["eligibility", /eligib|class year|\byear\b|grade|who can/i], ["location", /location|city|where|place/i], ["category", /category|type|field|kind/i], ["organization", /company|organi[sz]ation|employer|university|school|host|firm|lab/i],
  ["title", /name|title|program|role|position|opportunity|internship|event|item|what/i], ["notes", /note|comment|detail|description|^why\b/i],
];
export interface Mapping { table: string; kind: "opportunities" | "calendar" | "skip"; header: number; columns: Field[] }
export function guessMapping(t: Table): Mapping {
  const score = (r: Cell[]) => r.filter((c) => c.v && c.v.length < 40 && c.bool === undefined && GUESS.some(([, re]) => re.test(c.v))).length;
  const header = t.rows.slice(0, 8).reduce((best, r, i) => (score(r) > score(t.rows[best]!) ? i : best), 0);
  const width = Math.max(...t.rows.slice(0, 50).map((r) => r.length)), used = new Set<Field>();
  const columns = Array.from({ length: width }, (_, i): Field => {
    const h = t.rows[header]![i]?.v ?? "", f = h ? GUESS.find(([k, re]) => re.test(h) && !used.has(k))?.[0] ?? "ignore" : "ignore";
    if (f !== "ignore") used.add(f);
    return f;
  });
  if (used.has("applyLink") && !used.has("link")) columns[columns.indexOf("applyLink")] = "link";
  // With no separate name column, the organization column is the name.
  if (!used.has("title") && used.has("organization") && !used.has("date")) columns[columns.indexOf("organization")] = "title";
  const kind = used.has("date") && !used.has("applied") && !used.has("deadline") ? "calendar" : used.has("title") || used.has("organization") ? "opportunities" : "skip";
  return { table: t.name, kind, header, columns };
}

export interface PreviewRow {
  key: string; table: string; row: number; kind: "opportunity" | "event"; title: string; organization: string; category: Category; season: string; status: Status; appliedOn: string | null; appliedKnown: boolean; availability: Availability;
  fields: Partial<Record<"url" | "applyUrl" | "compensation" | "eligibility" | "location" | "summary" | "notes", string>> & { audience?: Audience; tags?: string[] }; priority: "starred" | "normal" | "low";
  dates: { type: EventType; date: string; precision: "day" | "month"; confirmed?: boolean; note?: string }[];
  unclear: { type: EventType; raw: string; why: string }[]; flags: string[]; action: "create" | "merge" | "skip" | "review"; match: { id: string; title: string; organization: string } | null; options: { id: string; title: string }[]; again: boolean;
}
/** A column's own label wins. Broad ones such as "Research" or "Tech" leave the finer choice to the title. */
const CAT_COLUMN: [Category, RegExp][] = [["quant", /quant|trading/i], ["competition", /compet|contest|hackathon/i], ["research", /research|\blabs?\b/i], ["software", /\bswe\b|software|\btech\b/i], ["math", /\bmath|teaching/i], ["summer", /financ|consult|summer/i]];
function category(v: string, title: string): Category {
  const exact = Object.entries(CATEGORIES).find(([k, l]) => l.toLowerCase() === v.toLowerCase() || k === v.toLowerCase())?.[0] as Category | undefined;
  if (exact) return exact;
  if (/\bstart-?ups?\b|y combinator/i.test(title)) return "startup";
  const broad = CAT_COLUMN.find(([, re]) => re.test(v))?.[0], own = guessCategory(title);
  if (broad === "research" && /\breu\b/i.test(title)) return "reu";
  return broad === "competition" && own !== "other" ? own : broad ?? (guessCategory(v) !== "other" ? guessCategory(v) : own);
}
/** What a calendar's own wording says a date is for. */
const ACTION_WORDS: [EventType, RegExp][] = [
  ["decision", /\bdecisions?\b|hear back|\bresults?\b/i], ["meeting", /info(rmation)? session|webinar|competition in|event in|\bvisit\b/i], ["target", /suggested|start checking|^(email|ask|apply|check|contact|message|register|finish|submit|request)\b/i],
  ["recommendation", /^(rec|recommendation|reference|letter)s?\b.*due/i], ["deadline", /deadline|\bdue\b|priority date|first[- ]round|closes?\b/i], ["opening", /\bopens?\b|\bopening\b|window|\bstarts?\b|released?/i],
];
const TENTATIVE = /expected|placeholder|suggested|sometime|probably|likely|~|\bwatch\b|\btbd\b/i;
/** Short names people use for places, so "CMU" finds "Carnegie Mellon". */
const SHORT: Record<string, string> = { cmu: "carnegie mellon", uncg: "unc greensboro", mit: "massachusetts institute technology", som: "school medicine", iqc: "international quant championship", dsi: "data science institute", sip: "summer internship program", urp: "undergraduate research program", hftc: "high frequency trading competition", hrt: "hudson river trading", swe: "software engineer" };
const FILLER = new Set(["deadline", "due", "open", "opens", "interview", "application", "applications", "closes", "rec", "letter", "decision", "the", "and", "for", "of", "at", "in", "x", "a", "to", "or"]);
const tokens = (name: string) => [...new Set(titleKey(name).split(" ").flatMap((w) => [w, ...(SHORT[w]?.split(" ") ?? [])]).filter((w) => w && !FILLER.has(w)))];
const mentions = (w: string, have: Set<string>) => have.has(w) || (w.length >= 4 && [...have].some((h) => h.startsWith(w) || (h.length >= 4 && w.startsWith(h))));
const STATUS_WORDS: [Status, RegExp][] = [
  ["rejected", /reject|denied|declined by/i], ["accepted", /accepted|admitted/i], ["offer", /offer/i], ["withdrawn", /withdr[ae]w/i], ["interview", /interview|phone screen/i], ["assessment", /\boa\b|assessment|hackerrank/i],
  ["awaiting", /waiting|pending|under review/i], ["contacted", /contacted|emailed/i], ["applying", /in progress|applying|started|drafting|working/i], ["planning", /plan|to apply|to do|todo/i], ["interested", /interested|maybe/i], ["skipped", /skip|not interested|pass\b/i],
];
const EVENT_WORDS: [EventType, RegExp][] = [["recommendation", /rec(ommendation)?\b|reference|letter/i], ["interview", /interview/i], ["assessment", /assessment|\boa\b/i], ["opening", /open/i], ["decision", /decision|result|notif|hear back/i], ["follow_up", /follow/i], ["meeting", /meeting|call\b/i], ["deadline", /deadline|due|close|appl/i]];

export function preview(ctx: Ctx, tables: Table[], maps: Mapping[], name = ""): PreviewRow[] {
  const { db } = ctx, day = today(ctx), bookSeason = normalizeSeason(name.match(/\b(spring|summer|fall|autumn|winter)\b.{0,3}20\d\d/i)?.[0]), out: PreviewRow[] = [], batch = new Map<string, PreviewRow>();
  for (const m of maps.filter((x) => x.kind !== "skip").sort((a) => (a.kind === "opportunities" ? -1 : 1))) {
    const t = tables.find((x) => x.name === m.table);
    if (!t) continue;
    const body = t.rows.slice(m.header + 1), at = m.columns.indexOf("title");
    // Names written as "Company — Role" are split when most rows do it and there's no company column.
    const joined = m.kind === "opportunities" && !m.columns.includes("organization") && at >= 0 && body.filter((r) => / — /.test(r[at]?.v ?? "")).length > body.length / 2;
    body.forEach((row, n) => { for (const cells of m.kind === "calendar" ? splitNames(row, at, m.columns.indexOf("eventType")) : [row]) {
      const get = (f: Field) => cells[m.columns.indexOf(f)] ?? null, val = (f: Field) => (m.columns.includes(f) ? clean(get(f)?.v, 4000) : "");
      const flags: string[] = [], dates: PreviewRow["dates"] = [], unclear: PreviewRow["unclear"] = [], cut = joined ? val("title").match(/^(.{2,80}?) — (.+)$/) : null;
      const title = clean(cut?.[2] ?? (val("title") || val("organization")), 200), organization = clean(cut?.[1] ?? (val("title") ? val("organization") : ""), 200);
      if (!title) continue;
      const add = (type: EventType, raw: string) => {
        if (!raw) return;
        const p = parseDate(raw);
        if (p?.date) { dates.push({ type, date: p.date, precision: p.precision }); if (p.ambiguous) flags.push(`${p.ambiguous}: ${p.raw}`); }
        else if (p) unclear.push({ type, raw: p.raw, why: p.ambiguous ?? "Couldn't read it" });
        else if (!/^(tbd|tba|n\/?a|none|-+|\?+|unknown|rolling|varies)$/i.test(raw)) unclear.push({ type, raw: clean(raw, 60), why: "Couldn't read this as a date" });
      };
      const cat = val("category") ? category(val("category"), `${title} ${organization}`) : guessCategory(`${title} ${organization}`);
      const season = normalizeSeason(val("season")) || normalizeSeason(title.match(/\b(spring|summer|fall|autumn|winter)\b.{0,4}20\d\d/i)?.[0]) || (cat === "competition" ? "" : bookSeason);
      const base = { table: m.table, row: m.header + n + 2, title, organization, season, category: cat, priority: "normal" as const, availability: "unknown" as Availability, status: "saved" as Status, appliedOn: null, appliedKnown: false, fields: {}, dates, unclear, flags, options: [], match: null, again: false };

      if (m.kind === "calendar") {
        const action = val("eventType"), wordy = action.split(" ").length > 1;
        add(ACTION_WORDS.find(([, re]) => re.test(action))?.[0] ?? EVENT_WORDS.find(([, re]) => re.test(`${action} ${title}`))?.[0] ?? "deadline", val("date"));
        if (!dates.length && !unclear.length) continue;
        const d = dates[0], sent = /\bapplied\b/i.test(action), then = sent ? action.match(/decisions?[^.;]*?\b([A-Z][a-z]{2,8}\.? \d{1,2})\b(?!,? \d{4})/)?.[1] : null;
        if (d) {
          if (then) { // "Applied, decisions by Feb 12" beside a full date: the year is the next time that day comes around
            const y = +d.date.slice(0, 4), next = [y, y + 1].map((x) => parseDate(`${then}, ${x}`)?.date).find((x) => x && x >= d.date);
            if (next) Object.assign(d, { type: "decision", date: next });
          }
          if (/\bsometime\b/i.test(action)) d.precision = "month";
          d.confirmed = !TENTATIVE.test(action) && !sent; if (wordy) d.note = action;
        }
        const pool = [...[...batch.values()].map((b) => ({ id: b.match?.id ?? `new:${b.key}`, title: b.title, organization: b.organization, dates: b.dates.map((x) => x.date), row: b as PreviewRow | null })), ...all(db, "SELECT id,title,organization FROM opportunities WHERE archived_at IS NULL").map((o) => ({ ...(o as { id: string; title: string; organization: string }), dates: all(db, "SELECT date FROM events WHERE opportunity_id=?", o.id).map((e) => e.date as string), row: null }))]
          .filter((x, i, l) => l.findIndex((y) => y.id === x.id) === i).map((x) => ({ ...x, have: new Set([...tokens(`${x.title} ${x.organization}`), ...initials(x.title, x.organization)]) }));
        // Rare words say more than common ones, and sharing the exact date helps settle a close call.
        const weight = (w: string) => Math.log(1 + pool.length / (1 + pool.filter((x) => mentions(w, x.have)).length));
        const find = (name: string) => {
          const want = tokens(name), total = want.reduce((n, w) => n + weight(w), 0) || 1;
          const hits = pool.map((x) => ({ p: x, s: want.filter((w) => mentions(w, x.have)).reduce((n, w) => n + weight(w), 0) / total + (d && x.dates.includes(val("date").slice(0, 10)) ? 0.2 : 0) })).filter((h) => h.s >= 0.45).sort((x, y) => y.s - x.s);
          const lead = hits[0] ? hits[0].s - (hits[1]?.s ?? 0) : 0;
          return { hits, sure: hits[0] && ((hits[0].s >= 0.6 && lead >= 0.1) || lead >= 0.4) ? hits[0].p : null };
        };
        const first = / \/ /.test(title) ? find(title.split(" / ")[0]!) : null; // "Lab / Fellowship" is mostly about the first
        const { hits, sure } = first?.sure ? first : find(`${title} ${organization}`);
        if (sent && !then && d && d.type !== "decision") { // it records that you applied, so it's a note and not a date
          if (sure?.row) sure.row.fields.notes = [sure.row.fields.notes, `${action} (${val("date").slice(0, 10)})`].filter(Boolean).join("\n");
          continue;
        }
        if (!sure) flags.push(hits.length ? "More than one item could match" : "No matching item found");
        // The calendar explains what a date is for, so it replaces a bare date from the main tab.
        if (sure?.row && d) { const bare = sure.row.dates.find((x) => x.date === val("date").slice(0, 10) && x.type === "deadline"); if (bare && d.type !== "deadline") sure.row.dates.splice(sure.row.dates.indexOf(bare), 1); else if (bare) { bare.confirmed = bare.confirmed !== false && d.confirmed; bare.note ??= d.note; d.confirmed = bare.confirmed; } }
        if (sure && d && d.date < day && ["meeting", "opening", "decision"].includes(d.type)) continue; // over, so there's nothing to remind you of
        out.push({ ...base, key: `event:${roleKey(organization, title)}:${dates[0]?.type}:${dates[0]?.date ?? unclear[0]?.raw}`, kind: "event", action: sure && dates.length ? "merge" : "review", match: sure && { id: sure.id, title: sure.title, organization: sure.organization }, options: hits.slice(0, 6).map((h) => ({ id: h.p.id, title: h.p.organization ? `${h.p.title}, ${h.p.organization}` : h.p.title })) });
        continue;
      }

      const p: PreviewRow = { ...base, key: "", kind: "opportunity", action: "create" };
      const linkCell = [get("link"), get("title"), ...cells].find((c) => c?.link || (c && /^https?:\/\//i.test(c.v)));
      const link = linkCell?.link ?? linkCell?.v;
      if (link) try { p.fields.url = webUrl(link); } catch { flags.push("The link couldn't be read"); }
      const apply = get("applyLink")?.link ?? (/^https?:\/\//i.test(val("applyLink")) ? val("applyLink") : "");
      if (apply && apply !== link) try { p.fields.applyUrl = webUrl(apply); } catch { /* the main link is still there */ }
      for (const [f, k] of [["pay", "compensation"], ["eligibility", "eligibility"], ["location", "location"], ["summary", "summary"], ["notes", "notes"]] as const) if (val(f)) p.fields[k] = val(f);
      const firstOnly = get("audience");
      if (firstOnly && (firstOnly.bool ?? /^(yes|y|x|✓|✔|only)/i.test(firstOnly.v))) { p.fields.audience = "under"; p.fields.eligibility = `For first-years only. ${p.fields.eligibility ?? ""}`.trim(); }
      add("deadline", val("deadline")); add("opening", val("opening")); add("recommendation", val("recommendation")); add("interview", val("interview"));
      if (/rolling/i.test(val("deadline"))) p.availability = "rolling";
      const pr = get("priority");
      if (pr?.v) p.priority = pr.bool === true || /high|top|star|★|⭐|^1$|^a$|must/i.test(pr.v) ? "starred" : /low|^3$|^c$|worth a (shot|try)|long shot/i.test(pr.v) ? "low" : "normal";
      if (pr?.v && pr.bool === undefined && /^[a-z][a-z ]{3,24}$/i.test(pr.v) && !/^(high|medium|normal|low|starred|top pick)$/i.test(pr.v)) p.fields.tags = [pr.v];
      // A status column can describe the program or you. Only words about you change your progress.
      const s = val("status"), avail = /^(applications? )?(now )?(open|opened)( now)?$/i.test(s) ? "open" : /^(applications? )?(closed|expired|filled)$/i.test(s) ? "closed" : /rolling/i.test(s) ? "rolling" : /not (yet )?(open|posted)|upcoming|coming soon|opens/i.test(s) ? "upcoming" : null;
      const mine = avail ? null : /^(not (yet )?(started|applied)|no|n)$/i.test(s) ? "saved" : /^(applied|submitted)\b/i.test(s) ? "applied" : STATUS_WORDS.find(([, re]) => re.test(s))?.[0] ?? null;
      if (avail) p.availability = avail as Availability;
      if (s && !avail && !mine && !/^(check|see)( the)? (site|page|website)$/i.test(s)) { flags.push(`Status “${clean(s, 40)}” wasn't recognized. It's kept in the notes.`); p.fields.notes = [p.fields.notes, `Status in spreadsheet: ${s}`].filter(Boolean).join("\n"); }
      const box = get("applied"), checked = box && (box.bool ?? (/^(yes|y|x|✓|✔|done|applied|submitted|1)$/i.test(box.v) ? true : /^(no|n|0)$/i.test(box.v) ? false : null));
      const about = `${val("eligibility")} ${val("notes")}`, sentOn = about.match(/\bapplied (?:on )?([A-Z][a-z]{2,8}\.? \d{1,2},? 20\d\d)/i)?.[1];
      const on = val("appliedOn") ? parseDate(val("appliedOn")) : checked && sentOn ? parseDate(sentOn) : null;
      if (mine) p.status = mine;
      if (checked === true || on?.date) { p.appliedKnown = true; if (!isSubmitted(p.status)) { if (mine && mine !== "saved") flags.push(`Marked applied, but the status says “${s}”`); else if (mine === "saved") flags.push(`Marked applied, but the status says “${s}”`); p.status = "applied"; } p.appliedOn = on?.date ?? null; if (avail === "upcoming") flags.push(`Marked applied, but the status says “${s}”`); }
      else if (checked === false && isSubmitted(p.status)) flags.push(`Status says “${s}”, but the applied box isn't checked`);
      if (flags.some((f) => /^Marked applied|applied box/.test(f))) p.action = "review";
      if (!mine && p.status === "saved") p.status = /strong/i.test(pr?.v ?? "") || p.priority === "starred" ? "interested" : p.availability === "upcoming" ? "watching" : "saved";
      // A date for something that isn't announced yet is a guess until the real one is posted.
      for (const x of dates) if (x.type === "deadline") x.confirmed = !(/not (yet )?posted/i.test(s) || /\bplaceholder\b/i.test(about));

      const content = `${postingKey(p.fields.url) ?? ""}|${roleKey(organization, title)}|${season}`;
      p.key = `opp:${content}`;
      const before = one(db, "SELECT o.* FROM import_items i JOIN opportunities o ON o.id=i.opportunity_id WHERE i.source_key=?", p.key);
      const lib = before ? { kind: "same" as const, row: before } : findMatch(db, "opportunities", { title, organization, season, url: p.fields.url });
      if (before) p.again = true;
      if (lib.kind !== "none") { p.match = { id: lib.row!.id, title: lib.row!.title, organization: lib.row!.organization }; if (lib.kind === "same" && p.action === "create") p.action = "merge"; if (lib.kind === "possible") { p.action = "review"; flags.push(`Might be the same as ${lib.row!.title}`); } }
      const twin = batch.get(p.key);
      if (twin) { twin.dates.push(...dates.filter((d) => !twin.dates.some((x) => x.type === d.type && x.date === d.date))); twin.flags.push(`Row ${p.row} repeats this item`); continue; }
      batch.set(p.key, p); out.push(p);
    } });
  }
  return out;
}

/** "A; B" in one calendar row is two items. When the action is written in as many parts, each part goes with its own item. */
function splitNames(row: Cell[], at: number, action: number): Cell[][] {
  const list = (i: number) => (row[i]?.v ?? "").split(/\s*;\s*/).filter(Boolean), names = at >= 0 ? list(at) : [];
  if (names.length < 2) return [row];
  const acts = action >= 0 ? list(action) : [];
  return names.map((v, i) => row.map((c, j) => (j === at ? { v } : j === action && acts.length === names.length ? { v: acts[i]! } : c)));
}
const initials = (title: string, org: string) => [title, org, `${org} ${title}`].map((t) => t.split(/[^A-Za-z&]+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).join("").toLowerCase()).filter((x) => x.length > 1);

// ---------- committing ----------

export interface Choice { action?: "create" | "merge" | "skip"; matchId?: string | null; dates?: Record<string, string>; status?: Status }
export function commit(ctx: Ctx, importId: string, maps: Mapping[], choices: Record<string, Choice>) {
  const imp = one(ctx.db, "SELECT * FROM imports WHERE id=?", importId);
  if (!imp) throw new UserError("That import has expired. Upload the file again.", 404);
  const sum = { created: 0, updated: 0, unchanged: 0, skipped: 0, dates: 0, unresolved: 0 }, made = new Map<string, string>();
  ctx.db.transaction(() => {
    for (const r of preview(ctx, JSON.parse(imp.tables), maps, imp.name)) {
      const c = choices[r.key] ?? {}, asked = c.action ?? r.action, dates = [...r.dates];
      r.unclear.forEach((u, i) => { const v = c.dates?.[i]; if (v && /^\d{4}-\d\d-\d\d$/.test(v)) dates.push({ type: u.type, date: v, precision: "day" }); else sum.unresolved++; });
      const action = r.again && asked !== "skip" ? "merge" : asked; // imported before, so never create a second copy
      if (action === "skip" || action === "review") { action === "review" ? sum.unresolved++ : sum.skipped++; continue; }
      let id: string | null = null;
      const target = c.matchId ?? r.match?.id ?? null;
      const linked = target?.startsWith("new:") ? made.get(target.slice(4)) ?? null : target;
      if (r.kind === "event") {
        if (linked) id = linked;
        else if (action === "create") {
          const k = `event:${roleKey(r.organization, r.title)}`; // several dates for one new item share it
          id = made.get(k) ?? null;
          if (!id) { id = createOpp(ctx, { title: r.title, organization: r.organization, category: r.category, season: r.season }, "import"); made.set(k, id); sum.created++; }
        }
        else { sum.unresolved++; continue; }
      } else {
        const status = c.status ?? r.status, input: OppInput = { title: r.title, category: r.category, ...(r.organization && { organization: r.organization }), ...(r.season && { season: r.season }), ...(r.availability !== "unknown" && { availability: r.availability }), priority: r.priority, ...r.fields };
        if (action === "merge" && linked) {
          id = linked;
          const o = mustGet(ctx.db, id), fill: OppInput = {};
          // Fill blanks only. What's already in the app wins.
          for (const [k, col] of [["organization", "organization"], ["season", "season"], ["url", "url"], ["compensation", "compensation"], ["eligibility", "eligibility"], ["location", "location"], ["summary", "summary"], ["applyUrl", "apply_url"], ["audience", "audience"], ["notes", "notes"]] as const) if (input[k] && !o[col] && !isUserSet(ctx, id, k)) (fill as Record<string, unknown>)[k] = input[k];
          if (r.priority === "starred" && o.priority === "normal" && !r.again) fill.priority = "starred";
          const advance = isSubmitted(status) && !isSubmitted(o.status);
          if (Object.keys(fill).length) updateOpp(ctx, id, fill);
          if (advance) setStatus(ctx, id, status, { appliedOn: r.appliedOn, appliedUnknown: !r.appliedOn, source: "import" });
          Object.keys(fill).length || advance ? sum.updated++ : sum.unchanged++;
        } else { id = createOpp(ctx, { ...input, status, appliedOn: r.appliedOn, appliedUnknown: isSubmitted(status) && !r.appliedOn }, "import"); sum.created++; }
        made.set(r.key, id);
        run(ctx.db, "INSERT OR REPLACE INTO import_items VALUES (?,?,?)", r.key, id, iso(ctx));
      }
      for (const d of dates) {
        const n = one(ctx.db, "SELECT COUNT(*) n FROM events WHERE opportunity_id=?", id)!.n;
        saveEvent(ctx, id, { type: d.type, date: d.date, precision: d.precision, confirmed: d.confirmed !== false, ...(d.note && { note: d.note }), source: "import" });
        if (one(ctx.db, "SELECT COUNT(*) n FROM events WHERE opportunity_id=?", id)!.n > n) sum.dates++;
      }
    }
    run(ctx.db, "UPDATE imports SET summary=? WHERE id=?", JSON.stringify(sum), importId);
    run(ctx.db, "UPDATE imports SET tables='[]' WHERE id<>?", importId);
  })();
  return sum;
}
export function storeImport(ctx: Ctx, name: string, tables: Table[]) {
  if (!tables.length) throw new UserError("There are no rows in that file.");
  const id = newId();
  insert(ctx.db, "imports", { id, name: clean(name, 200), tables: JSON.stringify(tables), created_at: iso(ctx) });
  return { id, name, tables: tables.map((t) => ({ name: t.name, rows: t.rows.length, sample: t.rows.slice(0, 6).map((r) => r.map((c) => c.v.slice(0, 80))) })), mappings: tables.map(guessMapping) };
}

// ---------- export ----------

// Spreadsheet apps run cells that begin with these characters, so they're neutralized.
const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function exportCsv(ctx: Ctx, kind: string): string {
  const { db } = ctx;
  if (kind === "calendar") return [["Name", "Organization", "Event type", "Date", "Time", "Time zone", "Confirmed", "Done", "Note"], ...all(db, "SELECT e.*, o.title, o.organization FROM events e JOIN opportunities o ON o.id=e.opportunity_id WHERE e.source<>? ORDER BY e.date", NOT_NEEDED).map((e) => [e.title, e.organization, e.type, e.precision === "month" ? e.date.slice(0, 7) : e.date, e.time, e.timezone, e.confirmed ? "yes" : "no", e.done_at ? "yes" : "no", e.note])].map((r) => r.map(csvCell).join(",")).join("\r\n");
  const deadline = new Map(all(db, "SELECT opportunity_id, MIN(CASE precision WHEN 'month' THEN substr(date, 1, 7) ELSE date END) d FROM events WHERE type='deadline' GROUP BY opportunity_id").map((r) => [r.opportunity_id, r.d]));
  return [["Name", "Organization", "Category", "Season", "Status", "Applied", "Date applied", "Priority", "Availability", "Deadline", "Link", "Location", "Pay", "Eligibility", "Notes", "Tags", "Archived"],
    ...all(db, "SELECT * FROM opportunities ORDER BY created_at").map((o) => [o.title, o.organization, CATEGORIES[o.category as Category], o.season, STATUSES[o.status as Status].label, o.applied_on || o.applied_unknown ? "TRUE" : "FALSE", o.applied_on, o.priority, AVAILABILITY[o.availability as Availability], deadline.get(o.id), o.url, o.location, o.compensation, o.eligibility, o.notes, JSON.parse(o.tags).join("; "), o.archived_at ? "yes" : "no"])].map((r) => r.map(csvCell).join(",")).join("\r\n");
}
