import type { Category, Eligibility, Profile } from "../shared/model.ts";
import { isDate } from "../shared/dates.ts";

const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
const NAMES = "jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec";
const M = `(${NAMES})[a-z]*\\.?`;
const make = (y: number, m: number, d: number) => { const s = `${y}-${pad(m)}-${pad(d)}`; return isDate(s) ? s : null; };

export interface ParsedDate { date: string | null; precision: "day" | "month"; ambiguous: string | null; raw: string }
/** Reads the first date in a string. Anything that would need a guess comes back as ambiguous, never filled in. */
export function parseDate(text: string): ParsedDate | null {
  const t = text.trim();
  let m = t.match(/\b(20\d\d)[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (m) { const d = make(+m[1]!, +m[2]!, +m[3]!); return d ? { date: d, precision: "day", ambiguous: null, raw: m[0] } : null; }
  m = t.match(new RegExp(`\\b${M}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s+(20\\d\\d))?\\b`, "i"));
  if (m) return named(m[0], m[1]!, m[2]!, m[3]);
  m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${M}(?:\\s*,?\\s+(20\\d\\d))?\\b`, "i"));
  if (m) return named(m[0], m[2]!, m[1]!, m[3]);
  m = t.match(new RegExp(`\\b${M}\\s*,?\\s+(20\\d\\d)\\b`, "i"));
  if (m) return { date: `${m[2]}-${pad(MONTH[m[1]!.slice(0, 3).toLowerCase()]!)}-01`, precision: "month", ambiguous: null, raw: m[0] };
  m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/);
  if (m) {
    const [a, b] = [+m[1]!, +m[2]!];
    if (!m[3]) return { date: null, precision: "day", ambiguous: "No year given", raw: m[0] };
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    if (a > 12) return { date: make(y, b, a), precision: "day", ambiguous: null, raw: m[0] };
    return { date: make(y, a, b), precision: "day", ambiguous: b <= 12 && a !== b ? "Read as month/day" : null, raw: m[0] };
  }
  return null;
  function named(raw: string, mon: string, day: string, year?: string): ParsedDate | null {
    if (!year) return { date: null, precision: "day", ambiguous: "No year given", raw };
    const d = make(+year, MONTH[mon.slice(0, 3).toLowerCase()]!, +day);
    return d ? { date: d, precision: "day", ambiguous: null, raw } : null;
  }
}

export interface FoundDate { type: "deadline" | "opening"; date: string; precision: "day" | "month"; evidence: string }
export function findDates(text: string): { dates: FoundDate[]; unclear: string[] } {
  const dates: FoundDate[] = [], unclear: string[] = [];
  const scan = (re: RegExp, type: FoundDate["type"]) => {
    for (const m of text.matchAll(re)) {
      const after = text.slice(m.index, m.index + m[0].length + 90).split(/(?<=[a-z\d)])[.;](?=\s+[A-Z])|\n\n/)[0]!;
      const p = parseDate(after.slice(m[0].length));
      const evidence = after.replace(/\s+/g, " ").trim();
      if (p?.date && !dates.some((d) => d.type === type && d.date === p.date)) dates.push({ type, date: p.date, precision: p.precision, evidence });
      else if (p && !p.date) unclear.push(evidence);
    }
  };
  scan(/\b(application\s+deadline|deadline(?:\s+to\s+apply)?|apply\s+(?:by|before)|applications?\s+(?:are\s+|is\s+)?due|applications?\s+(?:will\s+)?close[sd]?|closing\s+date|submit(?:ted)?\s+by)\b/gi, "deadline");
  scan(/\b(applications?\s+(?:will\s+)?open(?:s|ing)?|opens?\s+on|application\s+opening)\b/gi, "opening");
  return { dates: dates.filter((d) => !(d.type === "opening" && dates.some((x) => x.type === "deadline" && x.date === d.date))), unclear };
}

const YEARS: [Profile["year"], RegExp][] = [
  ["first-year", /\b((?<!\b(?:your|our|the|its|their|within|each)\s)first[-\s]years?|first year(?= of (?:college|university|undergrad|study|an? |their|the degree))|1st[-\s]years?|freshm[ae]n|rising sophomores?)\b/i],
  ["sophomore", /\b((?<!rising )sophomores?|second[-\s]years?|2nd[-\s]years?|rising juniors?)\b/i],
  ["junior", /\b((?<!rising )juniors?(?! (?:software|engineer|developer|analyst|trader|quant|front|back|full|web|data|dev))|third[-\s]years?|3rd[-\s]years?|penultimate[-\s]year|rising seniors?)\b/i],
  ["senior", /\b((?<!rising )seniors?(?= (?:in college|undergrad|students?|year|standing)|[,;.)]| and| or)|final[-\s]year|fourth[-\s]years?)\b/i],
];
const YEAR_LABEL: Record<string, string> = { "first-year": "first-years", sophomore: "sophomores", junior: "juniors", senior: "seniors" };

const RANGE: Record<string, string> = { "first-year": "first-year, second-year, third-year", "second-year": "second-year, third-year" };
/** Writes "first- and second-year" out in full, so each year can be found on its own. */
export const spellYears = (t: string) => t.replace(/\bfirst (?:(?:1|one) ?(?:-|–|or|to) ?(?:2|two)|2|two) years? (?:of|in|at) (?:their )?(?:university|college|undergrad\w*|school)/gi, "freshmen and sophomores").replace(/\b(first|second|third|1st|2nd|3rd)-(?=\s*(?:,|\/|&|and\b|or\b|to\b|through\b|–))/gi, "$1-year").replace(/\b(first-year|second-year) (?:to|through|–) third[-\s]years?/gi, (_, a: string) => RANGE[a.toLowerCase()]!);
/** Only sentences that talk about who can apply count as class-year evidence. */
const whoCanApply = (text: string) => text.split(/(?<=[.;!?])\s+|\n+/).filter((s) => s.length < 700 && !/\b(check|confirm|verify|unclear|ask)\b[^.;]{0,40}\b(first[-\s]year|freshm)/i.test(s) && /(open to|eligib|must|require|current(ly)?|rising|applicants?|students?|undergrad|pursuing|freshm|sophomores?|(?:first|second)[-\s]years?\b|cohort)/i.test(s));
export function classYears(text: string): { years: Profile["year"][]; orAbove: boolean; soft: boolean } {
  const s = whoCanApply(spellYears(text));
  return { years: YEARS.filter(([, re]) => s.some((x) => re.test(x))).map(([y]) => y), orAbove: s.some((x) => /\b(sophomores?|first[-\s]years?|freshm[ae]n)( standing| status| year)?,? (?:or|and) (?:above|higher|beyond|later|older|up)|at least (?:a )?(?:sophomore|first|one year)|completed (?:at least )?(?:\w+ )?(?:first|freshman|one|1) year/i.test(x)), soft: s.some((x) => /\b(preference|priority|prefer(?:red|s)?|prioriti[sz]\w+|encouraged?|especially|particularly|wants?|welcomes?|welcomed)\b[^.;]{0,40}\b(first[-\s]year|freshm|sophom)/i.test(x) || /\b(competitive|considered|unusual|uncommon|rarely|difficult|tough|hard) (?:for|to get as) (?:a )?(?:first[-\s]year|freshm)/i.test(x)) };
}

/** Rules decide eligibility. The result always says what it was based on and what still needs a look. */
export function checkEligibility(raw: string, degrees: string[], p: Profile, org = ""): { state: Eligibility; notes: string[]; checks: string[] } {
  const text = spellYears(raw), notes: string[] = [], checks: string[] = [];
  let bad = false, positive = false;
  const undergrad = ["first-year", "sophomore", "junior", "senior"].includes(p.year);
  const d = degrees.map((x) => x.toLowerCase());
  if (d.length) {
    const ba = d.some((x) => /bachelor|undergrad/.test(x));
    if (undergrad && !ba) { bad = true; notes.push(`Listed for ${degrees.join(" and ")} students`); }
    else if (ba) notes.push("Listed for bachelor's students");
  } else if (undergrad && /\b(ph\.?d\.?|doctoral|graduate)\s+(students?|candidates?)\s+only\b|\bcurrently (?:enrolled in|pursuing) an? (?:ph\.?d|doctora)/i.test(text) && !/bachelor|undergraduate/i.test(text)) {
    bad = true; notes.push("Asks for graduate students");
  }

  const title = text.split(/\. |\n/)[0]!, gradTitle = /\b(ph\.?d|doctoral|mba|master'?s|graduate) ?(?:students?|interns?|internship|resident|candidates?)?\b/i.exec(title), newGrad = /\bnew[-\s]grad(uate)?s?\b|\buniversity grad(uate)?s?\b|\bearly[- ]career\b/i.test(title);
  if (!bad && gradTitle && !/undergraduate|bachelor|\bbs\b/i.test(title)) {
    const who = /ph|doc/i.test(gradTitle[1]!) ? "PhD students" : /mba/i.test(gradTitle[1]!) ? "MBA students" : "graduate students";
    if (undergrad) { bad = true; notes.push(`Listed for ${who}`); } else if (!p.year) checks.push(`Listed for ${who}`);
  }
  if (!bad && newGrad && !/\bintern/i.test(title)) {
    if (undergrad && p.year !== "senior") { bad = true; notes.push("Full-time role for new graduates"); } else checks.push("Full-time role for new graduates");
  }

  // Some big names run programs for high schoolers. The graduation year they ask for is high school's, so nothing after this can rescue them.
  const teens = /\b(?:intended|designed|meant|open|only|exclusively|internship|program|fellowship|role) (?:is )?(?:for|to) (?:(?:current|graduating|exceptional|talented|rising|motivated|local) )*high[- ]school(?:ers|\s+(?:students?|seniors?|juniors?|graduates))\b[^.\n]{0,80}|\b(?:graduating|current) high[- ]school (?:students?|seniors?)\b[^.\n]{0,30}\b(?:will be invited|are invited|may apply|can apply|only)\b/i.exec(text)?.[0];
  if (undergrad && ((teens && !/\b(college|undergrad\w*|university)\b/i.test(teens)) || /\bhigh[- ]?school(?:er|ers)?\b/i.test(title) && !/\b(undergrad\w*|college)\b/i.test(title) && !/\bin high school\b|\bteach/i.test(title))) return { state: "ineligible", notes: ["For high school students"], checks: [] };

  const anyYear = /\b(all|any) (?:class |undergraduate )?(?:years?|undergraduates?|class standings?)\b/i.test(text);
  const sentences = whoCanApply(text), named = classYears(text).years;
  if (anyYear) { positive = undergrad || !p.year; notes.push("Open to all class years"); }
  else if (named.length) {
    const label = named.map((y) => YEAR_LABEL[y]).join(", ");
    if (!p.year) checks.push(`Mentions ${label}. Add your class year in Settings to check this.`);
    else if (named.includes(p.year)) { positive = true; notes.push(`Open to ${YEAR_LABEL[p.year]}`); }
    else if (undergrad && sentences.some((s) => named.some((y) => YEARS.find(([k]) => k === y)![1].test(s)) && /\b(must|only|required|limited to|exclusively)\b/i.test(s))) { bad = true; notes.push(`Limited to ${label}`); }
    else checks.push(`Mentions ${label}, not your year`);
  }

  // Campus programs that only take their own students.
  const campus = org.match(/\bUniversity of (?:California[-, ]+)?[A-Z]\w+|[A-Z]\w+ & [A-Z]\w+(?= — )|\b[A-Z][\w&]+(?= (?:University|College|Institute|State)\b)/)?.[0];
  if (campus && p.school && !p.school.toLowerCase().includes(campus.toLowerCase()) && new RegExp(`\\b(?:${campus.replace(/[&-]/g, ".")})\\b[^.;]{0,80}\\bonly\\b|\\bno visiting students|\\bmust be enrolled at ${campus.replace(/[&-]/g, ".")}`, "i").test(text)) { bad = true; notes.push(`Limited to ${campus} students`); }

  const there = /\b(?:residing|based|resident|living|studying|enrolled|(?:at )?(?:a )?universit(?:y|ies)|students?) in (?:the )?(Europe|UK|United Kingdom|EMEA|Hong Kong|Singapore|India|Australia|Canada|Ireland|China|mainland China|Asia|APAC)\b/i.exec(text);
  if (there && !/\b(us|u\.s\.|united states|america)\b/i.test(there.input.slice(there.index, there.index + 80))) checks.push(`For students in ${there[1]}`);
  if (/\bcuny\b/i.test(title) && p.school && !/cuny|city (university|college)|baruch|hunter|queens college/i.test(p.school)) { bad = true; notes.push("Limited to CUNY students"); }

  const grad = gradRange(text);
  if (grad) {
    if (!/^\d{4}-\d{2}$/.test(p.graduation)) checks.push(`Asks for graduation ${grad.label}. Add yours in Settings to check this.`);
    else if (p.graduation >= grad.from && p.graduation <= grad.to) { positive = true; notes.push(`Your graduation date fits (${grad.label})`); }
    else { bad = true; notes.push(`Asks for graduation ${grad.label}`); }
  }

  if (/\b(?:must be|only|requires?|restricted to)[^.]{0,60}\b(u\.?s\.?|united states) citizens?|citizenship (?:is )?required|\bu\.?s\.? citizens? (?:with|who|able|eligible)\b|citizens?(?:,| \/|\/)? ?(?:nationals?,? )?(?:(?:or|and) )?(?:lawful )?permanent residents?/i.test(text)) {
    const pr = /permanent resident/i.test(text);
    if (p.workAuth === "us_citizen" || (pr && p.workAuth === "permanent_resident")) notes.push("Meets the citizenship rule");
    else if (p.workAuth === "needs_sponsorship" || (p.workAuth === "permanent_resident" && !pr)) { bad = true; notes.push(pr ? "Limited to US citizens and permanent residents" : "Limited to US citizens"); }
    else checks.push(pr ? "Limited to US citizens and permanent residents" : "Requires US citizenship");
  } else if (/\b(not|unable to|cannot|does not|don't|doesn't)[^.]{0,40}sponsor/i.test(text)) {
    if (p.workAuth === "needs_sponsorship") { bad = true; notes.push("Doesn't offer visa sponsorship"); }
    else if (!p.workAuth) checks.push("Doesn't offer visa sponsorship");
  }
  if (!bad && !positive && !checks.length) checks.push("Class-year requirements aren't stated");
  return { state: bad ? "ineligible" : positive && !checks.length ? "eligible" : "uncertain", notes, checks };
}
export function gradRange(all: string): { from: string; to: string; label: string } | null {
  // What an earlier edition asked for isn't what this one asks for.
  const text = all.split(/(?<=[.;!?])\s+|\n+/).filter((x) => !/\b20\d\d (?:[\w-]+ ){0,2}edition\b|\blast year|\bprevious(?:ly)?\b/i.test(x)).join("\n");
  for (const m of text.matchAll(/\bgraduat(?:e|ing|ion)\b[^.;\n]{0,110}/gi)) {
    const s = m[0];
    const pts = [...s.matchAll(new RegExp(`(?:\\b(spring|summer|fall|winter|${NAMES})[a-z]*\\.?(?:\\s+\\d{1,2})?\\s*,?\\s+(?:of\\s+)?)?\\b(20\\d\\d)\\b`, "gi"))];
    if (!pts.length) continue;
    const month = (w: string | undefined, end: boolean) => !w ? (end ? 12 : 1) : ({ spring: end ? 6 : 1, summer: end ? 9 : 5, fall: end ? 12 : 8, winter: end ? 12 : 11 } as Record<string, number>)[w.toLowerCase()] ?? MONTH[w.slice(0, 3).toLowerCase()]!;
    const a = pts[0]!, b = pts[pts.length - 1]!;
    const notBefore = /\bnot\s+$/i.test(text.slice(Math.max(0, m.index - 5), m.index)) && /^graduat\w+ (before|prior to)\b/i.test(s), later = notBefore || pts.length === 1 && /\b(or later|or after|onwards?|no earlier)\b/i.test(s), earlier = pts.length === 1 && /\b(or earlier|or before|no later|by)\b/i.test(s);
    const from = earlier ? "0000-00" : `${a[2]}-${pad(month(a[1], false))}`, to = later ? "9999-99" : `${b[2]}-${pad(month(b[1], true))}`;
    if (from > to) continue;
    const label = pts.length > 1 ? `${a[0].trim()} to ${b[0].trim()}` : `${a[0].trim()}${later ? " or later" : earlier ? " or earlier" : ""}`;
    return { from, to, label };
  }
  return null;
}

const CAT_RULES: [Category, RegExp][] = [
  ["reu", /\breu\b|research experiences? for undergrad/i],
  ["competition", /\b(competitions?|hackathons?|contests?|olympiad|datathon|(case|trading|bank|fed) challenge)\b/i],
  ["fellowship", /\b(fellowship|fellows?\b|scholars? program|scholarship)/i],
  ["quant", /\b(quant(itative)?s?\b|trad(er|ing)\b|market mak|hedge fund|algorithmic trad)/i],
  ["ai_ml", /\b(machine learning|ml\b|ai\b|artificial intelligence|deep learning|nlp|computer vision|data scien|llms?\b|reinforcement learning|applied scientist)/i],
  ["math", /\b(math(s|ematics|ematical)?|combinatorics|number theory|topology|algebra)\b/i],
  ["research", /\b(research (assistant|intern|lab|scientist|engineer|group)|\blab(oratory)?\b|professor|postdoc)/i],
  ["software", /\b(software|swe|sde|full[-\s]?stack|front[-\s]?end|back[-\s]?end|developer|devops|sre|web engineer|mobile engineer|infrastructure|platform engineer|engineering intern)\b/i],
  ["summer", /\bsummer (program|school|institute|academy)/i],
  ["startup", /\b(startup|founding|early[-\s]stage|y combinator|seed[-\s]stage)\b/i],
];
export const guessCategory = (text: string): Category => CAT_RULES.find(([, re]) => re.test(text))?.[0] ?? "other";
export const clean = (s: unknown, max = 400) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
