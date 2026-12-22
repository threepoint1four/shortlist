import { all, one, type DB, type Row } from "./db.ts";

const TRACKING = /^(utm_.*|gh_src|ref|referrer|source|src|fbclid|gclid|mc_.*|lever-source.*|ashby_.*|jobboardsource|rx_.*)$/i;

export function canonicalUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const params = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  const path = u.pathname.replace(/\/{2,}/g, "/").replace(/\/(apply|application|index\.html?)?\/?$/i, "") || "/";
  return `${host}${path}${params.length ? "?" + new URLSearchParams(params) : ""}`;
}

export type AtsRef = { ats: "greenhouse" | "lever" | "ashby"; board: string; id: string };
export function atsRef(raw: string): AtsRef | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const p = u.pathname.split("/").filter(Boolean), h = u.hostname.toLowerCase();
  if (/(^|\.)greenhouse\.io$/.test(h)) {
    const i = p.indexOf("jobs");
    if (i > 0 && /^\d+$/.test(p[i + 1] ?? "")) return { ats: "greenhouse", board: p[i - 1]!, id: p[i + 1]! };
    if (p[0] === "embed" && u.searchParams.get("token")) return { ats: "greenhouse", board: u.searchParams.get("for") ?? "", id: u.searchParams.get("token")! };
  }
  const gh = u.searchParams.get("gh_jid");
  if (gh && /^\d+$/.test(gh)) return { ats: "greenhouse", board: "", id: gh };
  if (/^jobs\.(eu\.)?lever\.co$/.test(h) && p[1]) return { ats: "lever", board: p[0]!, id: p[1] };
  if (h === "jobs.ashbyhq.com" && p[1]) return { ats: "ashby", board: decodeURIComponent(p[0]!), id: p[1] };
  return null;
}
/** A stable identity for one posting, or null when the link is only a site's front page. */
export function postingKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const a = atsRef(raw);
  if (a) return `${a.ats}:${a.ats === "greenhouse" ? "" : a.board.toLowerCase() + ":"}${a.id.toLowerCase()}`;
  const wd = raw.match(/^https?:\/\/([\w-]+)\.wd\d+\.myworkdayjobs\.com\/.*_([A-Za-z]*-?\d[\w-]*?)(?:-\d)?(?:\/apply.*)?(?:[/?#].*)?$/);
  if (wd) return `workday:${wd[1]!.toLowerCase()}:${wd[2]!.toLowerCase()}`;
  const c = canonicalUrl(raw);
  if (!c || /^[^/]+\/?$/.test(c) || /\/(careers|jobs|internships|students|programs)$/.test(c)) return null;
  return `url:${c}`;
}

const strip = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9+#]+/g, " ").trim();
export const orgKey = (s: string) => strip(s).replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|the|plc|gmbh|group|holdings)\b/g, " ").replace(/\s+/g, " ").trim();

const ROMAN: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4" };
const NOISE = new Set(["intern", "interns", "internship", "internships", "the", "a", "an", "and", "of", "for", "at", "in", "program", "summer", "fall", "autumn", "winter", "spring", "undergraduate", "co", "op", "coop"]);
export function titleKey(title: string, org = ""): string {
  const drop = new Set(orgKey(org).split(" "));
  const words = strip(title).split(" ").map((w) => ROMAN[w] ?? w);
  const kept = words.filter((w) => w && !NOISE.has(w) && !/^20\d\d$/.test(w) && !drop.has(w));
  const key = (kept.length ? kept : words.filter((w) => !/^20\d\d$/.test(w))).map((w) => (w === "engineering" ? "engineer" : w === "developer" || w === "development" ? "engineer" : w === "swe" ? "software engineer" : w));
  return [...new Set(key.join(" ").split(" "))].sort().join(" ");
}

export function normalizeSeason(raw: string | null | undefined): string {
  if (!raw) return "";
  const s = raw.trim();
  if (/ongoing|year.?round|any\s?time/i.test(s)) return "Ongoing";
  const m = s.match(/\b(spring|summer|fall|autumn|winter)\b\W{0,3}(?:of\s+)?(20\d\d|'?\d\d\b)?/i) ?? null;
  const year = m?.[2] ?? s.match(/\b20\d\d\b/)?.[0];
  if (!m) return year ? year : s.length <= 24 ? s : "";
  const name = m[1]!.toLowerCase() === "autumn" ? "Fall" : m[1]![0]!.toUpperCase() + m[1]!.slice(1).toLowerCase();
  return year ? `${name} ${year.length > 3 ? year : "20" + year.replace("'", "")}` : name;
}
/** True once the season has clearly ended. */
export function seasonPast(season: string, today: string): boolean {
  const y = +(season.match(/20\d\d/)?.[0] ?? 0);
  if (!y) return false;
  const end = /winter/i.test(season) ? "03-20" : /spring/i.test(season) ? "05-31" : /summer/i.test(season) ? "08-01" : "12-20";
  return `${y}-${end}` < today;
}
export const roleKey = (org: string, title: string) => `${orgKey(org)}|${titleKey(title, org)}`;
export const keysFor = (o: { title: string; organization: string; url?: string | null; applyUrl?: string | null }) => ({
  // A job board's own ID identifies a posting better than the page describing it.
  posting_key: [postingKey(o.url), postingKey(o.applyUrl)].filter(Boolean).sort((a, b) => Number(a!.startsWith("url:")) - Number(b!.startsWith("url:")))[0] ?? null, role_key: roleKey(o.organization, o.title), org_key: orgKey(o.organization),
});

// Words that say what field a program is in, not which program it is.
const COMMON = new Set("software engineer research trading trader technology tech quant quantitative data science scientist machine learning ai ml first second year years freshman sophomore undergrad student students college university applied math mathematics statistics analyst developer product design hardware systems early career campus graduate us usa new york ny nyc chicago london san francisco remote virtual hybrid online site reu 1 2 3 4".split(" "));
/** Two names for one program, such as "First-Year Trading Program (FTTP)" and "FTTP, New York". It takes a shared distinctive word, and different cities stay apart. */
export function sameProgram(a: { title: string; organization: string }, b: { title: string; organization: string }): boolean {
  const orgs = (o: string) => o.split(/\s*(?:\/| — |\|)\s*/).map(orgKey).filter((x) => x.length > 1), under = (x: string, y: string) => x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
  if (!orgs(a.organization).some((x) => orgs(b.organization).some((y) => under(x, y)))) return false;
  const words = (o: typeof a) => new Set(titleKey(o.title.replace(/\bu\.s\.?(?!\w)/gi, "US").replace(/\bprogramme\b/gi, "program"), o.organization).split(" "));
  const A = words(a), B = words(b), both = [...A].filter((w) => B.has(w));
  return both.some((w) => !COMMON.has(w)) && both.length / Math.min(A.size, B.size) >= 0.75;
}

export type MatchResult = { kind: "same" | "possible" | "none"; row: Row | null };
/**
 * Find an existing record for the same role and cycle.
 * Different known cycles are always distinct. An unknown cycle with only a name match needs a person to decide.
 */
export function findMatch(db: DB, table: "opportunities" | "discoveries", o: { title: string; organization: string; season: string; url?: string | null; applyUrl?: string | null }, excludeId = ""): MatchResult {
  const k = keysFor(o);
  const cycleOk = (r: Row) => !r.season || !o.season || r.season === o.season;
  if (k.posting_key) {
    const hit = all(db, `SELECT * FROM ${table} WHERE posting_key = ? AND id <> ?`, k.posting_key, excludeId).find(cycleOk);
    if (hit) return { kind: "same", row: hit };
  }
  if (!k.org_key) {
    const hit = all(db, `SELECT * FROM ${table} WHERE role_key = ? AND id <> ?`, k.role_key, excludeId).find(cycleOk);
    return hit ? { kind: "same", row: hit } : { kind: "none", row: null };
  }
  const hits = all(db, `SELECT * FROM ${table} WHERE role_key = ? AND id <> ?`, k.role_key, excludeId).filter(cycleOk);
  if (!hits.length) return { kind: "none", row: null };
  const ats = (key: string | null) => (key && !key.startsWith("url:") ? key.split(":")[0] : null);
  // Two different posting IDs on the same system are two different postings, even with one title.
  const distinct = (r: Row) => !!ats(k.posting_key) && ats(k.posting_key) === ats(r.posting_key) && k.posting_key !== r.posting_key;
  const exact = hits.find((r) => r.season === o.season && !distinct(r));
  if (exact) return { kind: "same", row: exact };
  const loose = hits.find((r) => !distinct(r));
  return loose ? { kind: "possible", row: loose } : { kind: "none", row: null };
}
