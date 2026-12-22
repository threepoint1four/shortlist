import * as cheerio from "cheerio";
import type { Ctx } from "../context.ts";
import type { Availability, Category, OppType, Profile } from "../../shared/model.ts";
import { canonicalUrl, normalizeSeason, seasonPast } from "../normalize.ts";
import { clean, guessCategory, parseDate } from "../text.ts";
import { fromHtml } from "../html.ts";
import { today } from "../context.ts";
import { UserError } from "../settings.ts";
import { allowedByRobots } from "./robots.ts";
import { isStartup } from "../signals.ts";

export interface RawItem {
  externalId: string; title: string; organization: string; url: string; category: Category; type: OppType; season: string;
  location?: string; compensation?: string; description?: string; degrees?: string[]; availability?: Availability;
  deadline?: string; deadlineConfirmed?: boolean; postedAt?: string;
  /** Set by the daily job: a stable id, and when the posting itself was read. */
  id?: string; readAt?: string;
}
/** `complete` means the source lists everything it has, so a missing item really is gone. */
export interface SourceResult { items: RawItem[]; complete: boolean; checkedAt?: string }
export interface Adapter {
  name: string; describe: string; config: { key: string; label: string; placeholder: string }[];
  fetch(ctx: Ctx, config: Record<string, string>, profile: Profile): Promise<SourceResult>;
}

const STUDENT = /\b(intern(ship)?s?|co-?op|new grad(uate)?|early career|undergrad(uate)?s?|campus|student|fellowship|apprentice|summer (analyst|associate|program)|university grad)\b/i;
/** Jobs about interns rather than for them. */
const STAFF = /\b(recruiter|recruitment|head of|(intern(ship)?|campus|apprentice(ship)?) (program )?(manager|lead|planning|coordinator|partner)|technician)\b/i;
const forStudents = (title: string, commitment = "") => (STUDENT.test(title) || /^intern/i.test(commitment)) && !STAFF.test(title);
/** A startup's business or mixed internships still count as startup roles. Hardware and trades stay out of the way. */
const HARDWARE = /\b(mechanical|electrical|civil|chemical|manufacturing|hardware|firmware|analog|rf|asic|chip|materials|industrial|aerospace|naval|facilit\w+|supply|warehouse|mechatronics|test engineer\w*)\b/i;
const boardCategory = (title: string, org: string): Category => { const c = guessCategory(title); return c === "other" && isStartup(org) && !HARDWARE.test(title) ? "startup" : c; };
const epochDay = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
const board = (label: string, v?: string) => { if (!v || !/^[\w.%-]+$/.test(v)) throw new UserError(`Add the ${label} board name.`); return v; };
const seasonIn = (s: string) => normalizeSeason(s.match(/\b(spring|summer|fall|autumn|winter)\b.{0,4}20\d\d|20\d\d\s+(spring|summer|fall|autumn|winter)\b/i)?.[0]);

const simplifyCategory = (c: string, title: string): Category =>
  /quant/i.test(c) ? "quant" : /AI|ML|Data/.test(c) ? "ai_ml" : /software/i.test(c) ? "software" : guessCategory(title);

/** Programs in fields this tracker isn't about. */
const OFF_FIELD = /\b(law|legal|barristers?|accounting|audit|tax|nursing|pharmac\w+|pre-?health|medical|medicine|dental|veterinary|insurance|underwriting|civil engineering|construction|teach(ing|er)|education|hospitality|real estate|journalism|theat(er|re)|music|humanities|retail|agricultur\w+|biomedical)\b/i;

export const ADAPTERS: Record<string, Adapter> = {
  simplify: {
    name: "Simplify internship list", describe: "Public, community-curated feed of internships on GitHub", config: [{ key: "url", label: "listings.json address", placeholder: "https://raw.githubusercontent.com/…/listings.json" }],
    async fetch(ctx, c) {
      const url = c.url || "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json";
      const data = JSON.parse((await ctx.fetch(url, { maxBytes: 40_000_000, timeoutMs: 60_000 })).body);
      if (!Array.isArray(data)) throw new Error("The feed's format changed.");
      const day = today(ctx), items: RawItem[] = [];
      for (const x of data) {
        if (!x.active || x.is_visible === false || !x.url || !x.title) continue;
        const seasons = (x.terms ?? (x.season ? [x.season] : [])).map((t: string) => normalizeSeason(t)).filter((s: string) => s && s !== "N/A");
        const live = seasons.filter((s: string) => !seasonPast(s, day));
        if (seasons.length && !live.length) continue;
        const season = live[0] ?? "";
        items.push({
          externalId: `${x.id}@${season}`, title: clean(x.title, 200), organization: clean(x.company_name, 150), url: x.url, category: simplifyCategory(x.category ?? "", x.title), type: "role", season,
          location: clean((x.locations ?? []).slice(0, 4).join("; "), 200), degrees: x.degrees ?? [], availability: "open", postedAt: x.date_posted ? epochDay(x.date_posted) : undefined,
          description: x.sponsorship && x.sponsorship !== "Other" ? String(x.sponsorship) + "." : "",
        });
      }
      return { items, complete: true };
    },
  },
  greenhouse: {
    name: "Greenhouse job board", describe: "Student roles from one employer's official board", config: [{ key: "board", label: "Board name", placeholder: "scaleai" }],
    async fetch(ctx, c) {
      const b = board("Greenhouse", c.board), d = JSON.parse((await ctx.fetch(`https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`, { maxBytes: 60_000_000, timeoutMs: 60_000 })).body);
      return { complete: true, items: (d.jobs ?? []).filter((j: any) => forStudents(j.title)).map((j: any): RawItem => ({
        externalId: String(j.id), title: clean(j.title, 200), organization: clean(j.company_name || c.label || b, 150), url: j.absolute_url.includes("greenhouse.io") ? j.absolute_url : `https://boards.greenhouse.io/${b}/jobs/${j.id}`,
        category: boardCategory(j.title, c.label || j.company_name || b), type: "role", season: seasonIn(j.title), location: clean(j.location?.name, 200), availability: "open", postedAt: j.first_published?.slice(0, 10),
        description: fromHtml(fromHtml(j.content ?? "")).slice(0, 12_000),
        deadline: j.application_deadline?.slice(0, 10), deadlineConfirmed: !!j.application_deadline,
      })) };
    },
  },
  lever: {
    name: "Lever job board", describe: "Student roles from one employer's official board", config: [{ key: "board", label: "Board name", placeholder: "palantir" }],
    async fetch(ctx, c) {
      const b = board("Lever", c.board), d = JSON.parse((await ctx.fetch(`https://api.lever.co/v0/postings/${b}?mode=json`, { maxBytes: 20_000_000, timeoutMs: 30_000 })).body);
      return { complete: true, items: d.filter((j: any) => forStudents(j.text, j.categories?.commitment)).map((j: any): RawItem => ({
        externalId: j.id, title: clean(j.text, 200), organization: c.label || b[0]!.toUpperCase() + b.slice(1), url: j.hostedUrl, category: boardCategory(j.text, c.label || b), type: "role", season: seasonIn(j.text), location: clean(j.categories?.location, 200),
        description: [j.descriptionPlain, ...(j.lists ?? []).map((l: any) => fromHtml(l.content)), j.additionalPlain].filter(Boolean).join("\n").slice(0, 12_000), availability: "open", postedAt: new Date(j.createdAt).toISOString().slice(0, 10),
      })) };
    },
  },
  ashby: {
    name: "Ashby job board", describe: "Student roles from one employer's official board", config: [{ key: "board", label: "Board name", placeholder: "ramp" }],
    async fetch(ctx, c) {
      const b = board("Ashby", c.board), d = JSON.parse((await ctx.fetch(`https://api.ashbyhq.com/posting-api/job-board/${b}`, { maxBytes: 30_000_000, timeoutMs: 45_000 })).body);
      return { complete: true, items: (d.jobs ?? []).filter((j: any) => j.isListed !== false && (c.all === "1" || forStudents(j.title, j.employmentType))).map((j: any): RawItem => ({
        externalId: j.id, title: clean(j.title, 200), organization: c.label || b[0]!.toUpperCase() + b.slice(1), url: j.jobUrl, category: boardCategory(j.title, c.label || b), type: "role", season: seasonIn(j.title), location: clean(j.location, 200),
        description: String(j.descriptionPlain ?? "").slice(0, 12_000), availability: "open", postedAt: j.publishedAt?.slice(0, 10),
      })) };
    },
  },
  mathprograms: {
    name: "MathPrograms.org", describe: "REUs and math programs, run by the American Mathematical Society", config: [],
    async fetch(ctx) {
      const $ = cheerio.load((await ctx.fetch("https://www.mathprograms.org/db/programs")).body), day = today(ctx), items: RawItem[] = [];
      $("ol.ldt").each((_, ol) => {
        const org = clean($(ol).prevAll("h3").first().text(), 150);
        $(ol).children("li").each((_, li) => {
          const id = $(li).find("a[href^='/db/programs/']").attr("href")?.match(/\d+/)?.[0], title = clean($(li).find(`#j${id}`).text(), 200), text = clean($(li).text(), 500);
          if (!id || !title || !org) return;
          if (/\b(child care|travel (grant|support)|treasurer|prize|faculty|postdoc|graduate student|workshop for (faculty|teachers)|editor)\b/i.test(`${title} ${org}`)) return;
          const due = text.match(/deadline\s+(\d{4}\/\d\d\/\d\d)/i)?.[1], deadline = due ? parseDate(due)?.date ?? undefined : undefined;
          if (deadline && deadline < day) return;
          const code = $(li).find("a").first().text(), yy = code.match(/(2\d)[A-Z]*$/)?.[1], reu = /\breu(?=\d|\b)|research experience/i.test(`${title} ${code}`);
          items.push({ externalId: id, title, organization: org, url: `https://www.mathprograms.org/db/programs/${id}`, category: reu ? "reu" : /competition|contest/i.test(title) ? "competition" : "math", type: "program",
            season: seasonIn(title) || (yy && (reu || /summer/i.test(title)) ? `Summer 20${yy}` : ""), availability: "open", deadline, deadlineConfirmed: !!deadline });
        });
      });
      if (!items.length && !$("ol.ldt").length) throw new Error("The listing page's format changed.");
      return { items, complete: true };
    },
  },
  nsf_reu: {
    name: "NSF REU awards", describe: "Currently funded REU sites from the NSF award database", config: [],
    async fetch(ctx) {
      const [y, m] = today(ctx).split("-"), items: RawItem[] = [];
      const summer = +m! >= 6 ? +y! + 1 : +y!;
      for (let page = 0; page < 12; page++) {
        const q = new URLSearchParams({ keyword: '"REU Site"', printFields: "id,title,awardeeName,awardeeCity,awardeeStateCode,startDate,expDate,abstractText", expDateStart: `06/01/${summer}`, rpp: "25", offset: String(page * 25 + 1) });
        const awards = JSON.parse((await ctx.fetch(`https://api.nsf.gov/services/v1/awards.json?${q}`, { timeoutMs: 40_000, maxBytes: 5_000_000 })).body).response?.award ?? [];
        for (const a of awards) {
          if (!/\bREU\b/i.test(a.title)) continue;
          const [sm, , sy] = String(a.startDate).split("/");
          if (`${sy}-${sm}` > `${summer}-07`) continue; // funding begins after this summer
          const title = clean(String(a.title).replace(/^(collaborative research:\s*)?reu sites?\s*:?\s*/i, ""), 180);
          items.push({ externalId: `${a.id}@${summer}`, title: `${title || "Research experience"} REU`, organization: clean(a.awardeeName, 150), url: `https://www.nsf.gov/awardsearch/showAward?AWD_ID=${a.id}`, category: "reu", type: "program", season: `Summer ${summer}`,
            location: [a.awardeeCity, a.awardeeStateCode].filter(Boolean).join(", "), description: `${clean(a.abstractText, 6000)} NSF REU participants must be US citizens or permanent residents.`, availability: "unknown" });
        }
        if (awards.length < 25) break;
      }
      return { items, complete: false };
    },
  },
  underclass: {
    name: "Underclassmen Opportunities", describe: "Community list of programs for first- and second-years, kept on GitHub", config: [],
    async fetch(ctx, c) {
      const md = (await ctx.fetch(c.url || "https://raw.githubusercontent.com/cjxsez/underclassmen-opportunities/main/README.md", { maxBytes: 5_000_000 })).body, day = today(ctx), items: RawItem[] = [];
      const tables = [...md.matchAll(/<!-- (INTERNSHIPS|PROGRAMS|RESEARCH)_TABLE_START -->([\s\S]*?)<!-- \1_TABLE_END -->/g)];
      if (!tables.length) throw new Error("The list's format changed.");
      for (const [, section, body] of tables) for (const line of body!.split("\n")) {
        const cells = line.trim().replace(/^\||\|$/g, "").split(/\s*\|\s*/).map((x) => x.trim()), url = line.match(/href="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
        if (cells.length < 6 || !url || !/\[(OPEN|CLOSING SOON|OPENS? SOON|UPCOMING)\]/i.test(cells[0]!)) continue;
        const [status, org, role] = cells as [string, string, string], field = section === "INTERNSHIPS" ? "" : cells[3]!, location = cells[section === "INTERNSHIPS" ? 3 : 4]!, plain = (t: string) => clean(fromHtml(t).replace(/\*\*|\[([^\]]*)\]\([^)]*\)/g, "$1"), 6000);
        const title = clean(plain(role).split(/\s+—\s+(?=(?:final )?(?:deadline|opens?|eligib|summer 20\d\d;)\b)|\s+\((?!20\d\d\))|(?<=[a-z]): [A-Z][a-z]+ [a-z]/i)[0], 120), text = [plain(role), plain(field)].filter(Boolean).join(". ");
        const deadline = parseDate(role.match(/Deadline:\s*([^|;]*)/i)?.[1] ?? "")?.date ?? undefined, posted = parseDate(cells.at(-1)!)?.date ?? undefined;
        if (!title || (deadline && deadline < day)) continue;
        const guess = OFF_FIELD.test(`${title} ${plain(field).slice(0, 160)}`) ? "other" : guessCategory(`${title}. ${field}`);
        items.push({ externalId: canonicalUrl(url) + "#" + title.toLowerCase().replace(/\W+/g, "-").slice(0, 60), title, organization: clean(plain(org), 150), url, category: guess === "other" && !OFF_FIELD.test(text.slice(0, 260)) ? (section === "RESEARCH" ? "research" : "summer") : guess, type: "program", season: seasonIn(title), location: clean(plain(location), 200),
          description: `Listed for underclassmen. ${text}`, availability: /soon\]|upcoming/i.test(status!) && !/closing/i.test(status!) ? "upcoming" : /\brolling\b/i.test(text) ? "rolling" : "open", deadline, deadlineConfirmed: false, postedAt: posted });
      }
      return { items, complete: true };
    },
  },
  page: {
    name: "Official web page", describe: "Finds program and internship links on one page", config: [{ key: "url", label: "Page address", placeholder: "https://university.edu/opportunities" }],
    async fetch(ctx, c) {
      if (!(await allowedByRobots(ctx, c.url ?? ""))) throw new Error("This site asks automated readers not to visit this page.");
      const res = await ctx.fetch(c.url ?? ""), $ = cheerio.load(res.body), items = new Map<string, RawItem>();
      $("nav,footer,header").remove();
      $("a[href]").each((_, a) => {
        const title = clean($(a).text(), 200);
        let u: URL; try { u = new URL($(a).attr("href")!, res.url); } catch { return; }
        const key = canonicalUrl(u.href);
        if (!key || title.length < 12 || !(STUDENT.test(title) || /\b(reu|scholars?|research (program|experience)|summer|competition)\b/i.test(title))) return;
        items.set(key, { externalId: key, title, organization: c.label || u.hostname.replace(/^www\./, ""), url: u.href, category: guessCategory(title), type: "program", season: seasonIn(title), availability: "unknown" });
      });
      return { items: [...items.values()].slice(0, 200), complete: false };
    },
  },
  rss: {
    name: "RSS or Atom feed", describe: "New entries from any public feed", config: [{ key: "url", label: "Feed address", placeholder: "https://example.org/feed.xml" }],
    async fetch(ctx, c) {
      const $ = cheerio.load((await ctx.fetch(c.url ?? "")).body, { xml: true });
      return { complete: false, items: $("item,entry").toArray().slice(0, 200).flatMap((el): RawItem[] => {
        const e = $(el), title = clean(e.children("title").text(), 200), url = clean(e.children("link").text() || e.children("link").attr("href"), 1000);
        if (!title || !canonicalUrl(url)) return [];
        const description = fromHtml(e.children("description,summary,content").first().text()).slice(0, 6000);
        return [{ externalId: canonicalUrl(url)!, title, organization: c.label || new URL(url).hostname.replace(/^www\./, ""), url, category: guessCategory(`${title} ${description.slice(0, 300)}`), type: "program", season: seasonIn(title), description }];
      }) };
    },
  },
  search: {
    name: "Web search", describe: "Runs saved searches through Brave Search (needs BRAVE_API_KEY)", config: [{ key: "query", label: "Search for", placeholder: "summer 2027 undergraduate math research program" }],
    async fetch(ctx, c) {
      if (!ctx.config.braveKey) throw new Error("Add BRAVE_API_KEY to use web search.");
      const d = JSON.parse((await ctx.fetch(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: c.query ?? "", count: "20" })}`, { headers: { "x-subscription-token": ctx.config.braveKey } })).body);
      return { complete: false, items: (d.web?.results ?? []).map((r: any): RawItem => ({ externalId: canonicalUrl(r.url)!, title: clean(fromHtml(r.title), 200), organization: clean(r.profile?.name || new URL(r.url).hostname.replace(/^www\./, ""), 150), url: r.url, category: guessCategory(r.title), type: "program", season: seasonIn(r.title), description: clean(fromHtml(r.description ?? ""), 1000), availability: "unknown" })) };
    },
  },
};

/** Turns a pasted careers link into a source, so watching a company needs no board name. */
export function sourceFromUrl(raw: string): { kind: string; config: Record<string, string>; label: string } | null {
  let u: URL; try { u = new URL(raw); } catch { return null; }
  const p = u.pathname.split("/").filter(Boolean), h = u.hostname;
  const name = (b: string) => b.replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  if (/greenhouse\.io$/.test(h)) { const b = u.searchParams.get("for") ?? (p[0] === "v1" ? p[2] : p[0]); return b ? { kind: "greenhouse", config: { board: b }, label: name(b) } : null; }
  if (/^jobs\.(eu\.)?lever\.co$/.test(h) && p[0]) return { kind: "lever", config: { board: p[0] }, label: name(p[0]) };
  if (h === "jobs.ashbyhq.com" && p[0]) return { kind: "ashby", config: { board: p[0] }, label: name(decodeURIComponent(p[0])) };
  return { kind: /\.(xml|rss|atom)$|\/(feed|rss)\/?$/.test(u.pathname) ? "rss" : "page", config: { url: u.href }, label: h.replace(/^www\./, "") };
}
