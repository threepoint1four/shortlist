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
  m = t.match(/^(20\d\d)-(0[1-9]|1[0-2])$/); // how the export writes a month
  if (m) return { date: `${t}-01`, precision: "month", ambiguous: null, raw: t };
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

/** "1st year master's students" and "first-year analysts" aren't first-years. */
const NOT_COLLEGE = String.raw`(?!['’]?\s+(?:of\s+)?(?:an?\s+|their\s+|your\s+|early\s+)?(?:master|ph\.?\s?d|doctora|graduate\b|grad\b|mba\b|law\b|j\.?d\b|medical|associate|analyst))`;
const YEARS: [Profile["year"], RegExp][] = [
  ["first-year", new RegExp(String.raw`\b((?<!\b(?:your|our|the|its|their|within|each)\s)first[-\s]years?|first year(?= of (?:college|university|undergrad|study|an? |their|the degree))|1st[-\s]years?|freshm[ae]n|rising sophomores?)\b${NOT_COLLEGE}`, "i")],
  ["sophomore", new RegExp(String.raw`\b((?<!rising )sophomores?|second[-\s]years?|2nd[-\s]years?|rising juniors?)\b${NOT_COLLEGE}`, "i")],
  ["junior", /\b((?<!rising )juniors?(?! (?:colleges?|faculty|research(?:ers?)?|scientists?|staff|colleagues?|members?|software|engineer|developer|analyst|trader|quant|front|back|full|web|data|dev))|third[-\s]years?|3rd[-\s]years?|penultimate[-\s]year|rising seniors?)\b/i],
  ["senior", /\b((?<!rising )seniors?(?= (?:in college|undergrad|students?|year|standing)|[,;.)]| and| or)|final[-\s]year|fourth[-\s]years?)\b/i],
];
const YEAR_LABEL: Record<string, string> = { "first-year": "first-years", sophomore: "sophomores", junior: "juniors", senior: "seniors" };

const RANGE: Record<string, string> = { "first-year": "first-year, second-year, third-year", "second-year": "second-year, third-year" };
/** Writes "first- and second-year" out in full, so each year can be found on its own. */
const COLLEGE = ["first-year", "second-year", "third-year", "fourth-year"], nth = (w: string) => ({ f: w[1] === "o" ? 3 : 0, s: 1, t: 2 } as Record<string, number>)[w[0]!.toLowerCase()] ?? +w[0]! - 1;
export const spellYears = (t: string) => t.replace(/\bnot yet (?:entering|in|started) (?:their |the )?(?:third|3rd|junior)[-\s]year/gi, "freshmen and sophomores").replace(/\b(first|second|1st|2nd)(?:[-\s]year)?\s?(?:to|through|–|-)\s?(third|fourth|3rd|4th)[-\s]years?/gi, (_, a: string, b: string) => COLLEGE.slice(nth(a), nth(b) + 1).join(", ")).replace(/\bfirst (?:(?:1|one) ?(?:-|–|or|to) ?(?:2|two)|2|two) years? (?:of|in|at) (?:their )?(?:university|college|undergrad\w*|school)/gi, "freshmen and sophomores").replace(/\b(first|second|third|1st|2nd|3rd)-(?=\s*(?:,|\/|&|and\b|or\b|to\b|through\b|–))/gi, "$1-year").replace(/\b(first-year|second-year) (?:to|through|–) third[-\s]years?/gi, (_, a: string) => RANGE[a.toLowerCase()]!);
/** Only sentences that talk about who can apply count as class-year evidence. */
const whoCanApply = (text: string) => text.split(/(?<=[.;!?])\s+|\n+/).filter((s) => s.length < 700 && !/\b(check|confirm|verify|unclear|ask)\b[^.;]{0,40}\b(first[-\s]year|freshm)/i.test(s) && /(open to|eligib|must|require|current(ly)?|rising|applicants?|students?|undergrad|pursuing|freshm|sophomores?|(?:first|second)[-\s]years?\b|cohort)/i.test(s));
export function classYears(text: string): { years: Profile["year"][]; orAbove: boolean; soft: boolean } {
  const s = whoCanApply(spellYears(text));
  return { years: YEARS.filter(([, re]) => s.some((x) => re.test(x))).map(([y]) => y), orAbove: s.some((x) => /\b(sophomores?|first[-\s]years?|freshm[ae]n)( standing| status| year)?,? (?:or|and) (?:above|higher|beyond|later|older|up)|at least (?:a )?(?:sophomore|first|one year)|completed (?:at least )?(?:\w+ )?(?:first|freshman|one|1) year/i.test(x)), soft: s.some((x) => /\b(preference|priority|prefer(?:red|s)?|prioriti[sz]\w+|encouraged?|especially|particularly|wants?|welcomes?|welcomed)\b[^.;]{0,40}\b(first[-\s]year|freshm|sophom)/i.test(x) || /\b(competitive|considered|unusual|uncommon|rarely|difficult|tough|hard) (?:for|to get as) (?:a )?(?:first[-\s]year|freshm)/i.test(x)) };
}

// Which degree a posting asks for, in its own words. A job site's tags are often wrong, so the posting wins.
const GRADUATE = String.raw`(?:ph\.?\s?d\.?|doctora(?:te|l)|master(?:['’]?s)?|m\.?s\.?c?|m\.?eng|mba|(?<!under)graduate(?:[- ]level)?(?= (?:degree|program|student|candidate|school|studies)\b)|advanced degree)(?![a-z])`;
const BACHELOR = String.raw`(?:bachelor(?:['’]?s)?|undergrad(?:uate)?s?|b\.?s\.?c?|b\.?a\.?|b\.?eng|associate['’]?s|any degree|all degree)(?![a-z])`;
const STUDYING = String.raw`\b(?:pursuing|pursuit of|enrol\w+|enrollment|working towards?|progress(?:ing)? towards?|studying (?:for|towards?)|completing|graduat\w+[^.;\n]{0,45} with an?)\b`;
const SEEKS_GRAD = new RegExp(`${STUDYING}[^;\\n]{0,70}?(?<![a-z])${GRADUATE}`, "i"), SEEKS_BACHELOR = new RegExp(`${STUDYING}[^;\\n]{0,70}?(?<![a-z])${BACHELOR}|\\b(?:undergraduates?|undergrads?|college students?|bachelor['’]?s (?:students?|candidates?))\\b(?! (?:degree|diploma|gpa|transcript))`, "i");
const GRAD_STUDENTS = new RegExp(`(?:^|\\b(?:for|to|from|seeking|hiring|(?<!\\bas )an?|are|current|full-time)\\s)(?:[-•*]\\s*)?(?:(?:current|full-time|exceptional|enrolled)\\s+)*${GRADUATE}(?:\\s*(?:/|,|or|and)\\s*${GRADUATE})*\\s+(?:students?|candidates?)\\b(?! (?:panel|life|seminar|associat|communit|housing|researcher|poster|colleague))`, "i");
const GRAD_NEEDED = new RegExp(`(?<![a-z])${GRADUATE}[^.;\\n]{0,50}\\b(?:is|are) required\\b|\\brequires? an? (?:[\\w'’]+ ){0,2}?${GRADUATE}`, "i"), ANY_GRAD = new RegExp(`(?<![a-z])${GRADUATE}|\\bgraduate degrees\\b`, "i"), ANY_BACHELOR = new RegExp(`(?<![a-z])${BACHELOR}`, "i");
const PREFERRED = /\b(prefer\w*|preference|(?:a|strong|big) plus|bonus|ideal\w*|nice to have)\b/i, ASIDE = /\b(mentor\w*|faculty|alumni|alums?|alongside|co-?advis\w+)\b|\bnot (?:need|require)|\bno ph|[$]\s?\d|\b(?:rate|pay|hourly)\b/i;
/** Lines that decide who can apply, which the public listings file must always carry. */
export const saysDegree = (line: string) => !ASIDE.test(line) && (SEEKS_GRAD.test(line) || SEEKS_BACHELOR.test(line) || GRAD_STUDENTS.test(line) || GRAD_NEEDED.test(line) || (PREFERRED.test(line) && ANY_GRAD.test(line)));
export function degreeAsked(text: string): { only: string; prefers: boolean } {
  // Full stops inside "Ph.D." and "M.S." don't end a sentence.
  const lines = text.split(/\n+|(?<=[a-z0-9)]{2}[.!?])\s+(?=[A-Z-])/).map((x) => x.trim()).filter((x) => x && !ASIDE.test(x));
  const grads = lines.filter((x) => { const m = x.match(SEEKS_GRAD); return (m && !ANY_BACHELOR.test(m[0]) && !SEEKS_BACHELOR.test(x)) || ((GRAD_STUDENTS.test(x) || GRAD_NEEDED.test(x)) && !ANY_BACHELOR.test(x)); }), firm = grads.filter((x) => !PREFERRED.test(x));
  const open = lines.some((x) => SEEKS_BACHELOR.test(x)) || /\bREU\b|\bresearch experiences? for undergrad/i.test(text), said = firm.join(" ");
  const phd = /ph\.?\s?d|doctora/i.test(said), ms = /master|\bm\.?s\b|\bm\.?eng\b|\bmba\b/i.test(said);
  return { only: !firm.length || open ? "" : phd && ms ? "master's or PhD students" : phd ? "PhD students" : ms ? "master's students" : "graduate students", prefers: lines.some((x) => PREFERRED.test(x) && ANY_GRAD.test(x) && !ANY_BACHELOR.test(x)) };
}
/** When someone in this year usually finishes, give or take a year. */
export function usualGraduation(year: Profile["year"], day: string): { from: string; to: string; year: number } | null {
  const n = ["senior", "junior", "sophomore", "first-year"].indexOf(year);
  if (n < 0) return null;
  const end = +day.slice(0, 4) + (+day.slice(5, 7) >= 7 ? 1 : 0) + n;
  return { from: n ? `${end - 1}-05` : `${end}-01`, to: `${end + 1}-12`, year: end };
}
const ANY_YEAR = String.raw`(?:sophomores?|juniors?|seniors?|freshm[ae]n|(?:first|second|third|fourth|final|penultimate|1st|2nd|3rd|4th)[-\s]year)`;
/** "Rising senior or recent graduate" states a requirement even without the word "must". */
const STATES_YEAR = new RegExp(`(?:^|\\()(?:[-•*·–]\\s*)?(?:you(?:['’]re| are) |are |be )?(?:an? )?(?:(?:current|currently|college|rising|active) )*(?:an? )?${ANY_YEAR}\\b|\\b(?:enrolled|pursuing|studying|students?)\\b[^.;\\n]{0,80}\\bas (?:an? )?(?:(?:current|rising) )?${ANY_YEAR}\\b`, "i");
const LOOSELY = /\b(mostly|primarily|mainly|prefer\w*|preference|priority|ideal\w*|encourag\w*|particularly|especially|typically|generally|usually|welcomed?|such as|includ\w+|mentor\w*|recruit\w*|considered)\b/i;

export const COLLEGE_YEARS: Profile["year"][] = ["first-year", "sophomore", "junior", "senior"];
const plus = (m: string, k: number) => (/^(0000|9999)/.test(m) ? m : `${+m.slice(0, 4) + k}${m.slice(4)}`);

/**
 * Rules decide eligibility. The result always says what it was based on and what still needs a look.
 * `wait` is how many years until you'd fit, when time is the only thing in the way. Otherwise it's 0.
 */
export function checkEligibility(raw: string, degrees: string[], p: Profile, org = "", day = new Date().toISOString().slice(0, 10)): { state: Eligibility; notes: string[]; checks: string[]; wait: number } {
  const text = spellYears(raw), notes: string[] = [], checks: string[] = [];
  let bad = false, positive = false, never = false;
  const at = COLLEGE_YEARS.indexOf(p.year), undergrad = at >= 0, later = COLLEGE_YEARS.slice(at + 1), waits: number[] = [];
  /** Ruled out by timing alone. 0 years means waiting won't help. */
  const tooSoon = (note: string, years: number) => { bad = true; notes.push(note); waits.push(years); };
  const d = degrees.map((x) => x.toLowerCase()).filter((x) => x !== "incomplete"); // a tag that names no degree
  const ba = d.some((x) => /bachelor|undergrad/.test(x)), asked = degreeAsked(text);
  if (undergrad && d.length && !ba) { bad = never = true; notes.push(`Listed for ${degrees.filter((x) => !/^incomplete$/i.test(x)).join(" and ")} students`); }
  else if (asked.only && undergrad) { bad = never = true; notes.push(`Asks for ${asked.only}`); }
  else {
    if (ba) notes.push("Listed for bachelor's students");
    if (asked.only && !p.year) checks.push(`Asks for ${asked.only}`);
    else if (asked.prefers && (undergrad || !p.year)) checks.push("Prefers graduate students");
  }

  const title = text.split(/\. |\n/)[0]!, gradTitle = /\b(ph\.?d|doctoral|mba|master'?s|graduate) ?(?:students?|interns?|internship|resident|candidates?)?\b/i.exec(title), newGrad = /\bnew[-\s]grad(uate)?s?\b|\buniversity grad(uate)?s?\b|\bearly[- ]career\b/i.test(title);
  if (!bad && gradTitle && !/undergraduate|bachelor|\bbs\b/i.test(title)) {
    const who = /ph|doc/i.test(gradTitle[1]!) ? "PhD students" : /mba/i.test(gradTitle[1]!) ? "MBA students" : "graduate students";
    if (undergrad) { bad = never = true; notes.push(`Listed for ${who}`); } else if (!p.year) checks.push(`Listed for ${who}`);
  }
  if (!bad && newGrad && !/\bintern/i.test(title)) {
    if (undergrad && p.year !== "senior") { bad = never = true; notes.push("Full-time role for new graduates"); } else checks.push("Full-time role for new graduates");
  }

  // Some big names run programs for high schoolers. The graduation year they ask for is high school's, so nothing after this can rescue them.
  const teens = /\b(?:intended|designed|meant|open|only|exclusively|internship|program|fellowship|role) (?:is )?(?:for|to) (?:(?:current|graduating|exceptional|talented|rising|motivated|local) )*high[- ]school(?:ers|\s+(?:students?|seniors?|juniors?|graduates))\b[^.\n]{0,80}|\b(?:graduating|current) high[- ]school (?:students?|seniors?)\b[^.\n]{0,30}\b(?:will be invited|are invited|may apply|can apply|only)\b/i.exec(text)?.[0];
  if (undergrad && ((teens && !/\b(college|undergrad\w*|university)\b/i.test(teens)) || /\bhigh[- ]?school(?:er|ers)?\b/i.test(title) && !/\b(undergrad\w*|college)\b/i.test(title) && !/\bin high school\b|\bteach/i.test(title))) return { state: "ineligible", notes: ["For high school students"], checks: [], wait: 0 };

  const anyYear = /\b(all|any) (?:class |undergraduate )?(?:years?|undergraduates?|class standings?)\b/i.test(text);
  const sentences = whoCanApply(text), named = classYears(text).years;
  const turnsAway = (y: Profile["year"]) => { const who = YEARS.find(([k]) => k === y)![1].source; return new RegExp(`\\b(?:unable to|can(?:no|['’])t|do(?:es)? not|not able to|won['’]t|will not)\\b[^.;\\n]{0,30}\\b(?:accept|consider|hire|take)\\w*[^.;\\n]{0,60}?${who}|\\bnot (?:open|available) to [^.;\\n]{0,30}?${who}|${who}[^.;\\n]{0,25} (?:are|is) (?:not (?:eligible|accepted|considered)|ineligible)`, "i").test(text); };
  const until = (open: Profile["year"][]) => { const next = later.find((y) => open.includes(y)); return next ? COLLEGE_YEARS.indexOf(next) - at : 0; };
  if (undergrad && turnsAway(p.year)) { const open = later.filter((y) => !turnsAway(y)), asked = open.filter((y) => named.includes(y)); tooSoon(`Not open to ${YEAR_LABEL[p.year]}`, until(asked.length ? asked : open)); }
  else if (anyYear) { positive = undergrad || !p.year; notes.push("Open to all class years"); }
  else if (named.length) {
    const label = named.map((y) => YEAR_LABEL[y]).join(", ");
    if (!p.year) checks.push(`Mentions ${label}. Add your class year in Settings to check this.`);
    else if (named.includes(p.year)) { positive = true; notes.push(`Open to ${YEAR_LABEL[p.year]}`); }
    else if (undergrad && sentences.some((s) => named.some((y) => YEARS.find(([k]) => k === y)![1].test(s)) && (/\b(must|only|required|limited to|exclusively)\b/i.test(s) || (STATES_YEAR.test(s.trim()) && !LOOSELY.test(s))))) tooSoon(`Limited to ${label}`, until(named));
    else checks.push(`Mentions ${label}, not your year`);
  }

  // Campus programs that only take their own students.
  const campus = org.match(/\bUniversity of (?:California[-, ]+)?[A-Z]\w+|[A-Z]\w+ & [A-Z]\w+(?= — )|\b[A-Z][\w&]+(?= (?:University|College|Institute|State)\b)/)?.[0];
  if (campus && p.school && !p.school.toLowerCase().includes(campus.toLowerCase()) && new RegExp(`\\b(?:${campus.replace(/[&-]/g, ".")})\\b[^.;]{0,80}\\bonly\\b|\\bno visiting students|\\bmust be enrolled at ${campus.replace(/[&-]/g, ".")}`, "i").test(text)) { bad = never = true; notes.push(`Limited to ${campus} students`); }

  const there = /\b(?:residing|based|resident|living|studying|enrolled|(?:at )?(?:a )?universit(?:y|ies)|students?) in (?:the )?(Europe|UK|United Kingdom|EMEA|Hong Kong|Singapore|India|Australia|Canada|Ireland|China|mainland China|Asia|APAC)\b/i.exec(text);
  if (there && !/\b(us|u\.s\.|united states|america)\b/i.test(there.input.slice(there.index, there.index + 80))) checks.push(`For students in ${there[1]}`);
  if (/\bcuny\b/i.test(title) && p.school && !/cuny|city (university|college)|baruch|hunter|queens college/i.test(p.school)) { bad = never = true; notes.push("Limited to CUNY students"); }

  const grad = gradRange(text);
  if (grad) {
    const usual = usualGraduation(p.year, day), known = /^\d{4}-\d{2}$/.test(p.graduation), mine = known ? p.graduation : usual ? `${usual.year}-05` : "";
    const fits = mine >= grad.from && mine <= grad.to, years = undergrad ? [1, 2, 3].find((k) => mine >= plus(grad.from, k) && mine <= plus(grad.to, k)) ?? 0 : 0;
    // Without your date, your class year is enough to rule out one that's years away.
    const off = known ? !fits : !!usual && (grad.to < usual.from || grad.from > usual.to);
    if (grad.soft && (off || !known)) checks.push(`Prefers graduation ${grad.label}${off ? "" : ". Add yours in Settings to check this."}`);
    else if (off) tooSoon(known ? `Asks for graduation ${grad.label}` : `Asks for graduation ${grad.label}, and ${YEAR_LABEL[p.year]} usually finish in ${usual!.year}`, years);
    else if (!known) checks.push(`Asks for graduation ${grad.label}. Add yours in Settings to check this.`);
    else { positive = true; notes.push(`Your graduation date fits (${grad.label})`); }
  }

  if (/\b(?:must be|only|requires?|restricted to)[^.]{0,60}\b(u\.?s\.?|united states) citizens?|citizenship (?:is )?required|\bu\.?s\.? citizens? (?:with|who|able|eligible)\b|citizens?(?:,| \/|\/)? ?(?:nationals?,? )?(?:(?:or|and) )?(?:lawful )?permanent residents?/i.test(text)) {
    const pr = /permanent resident/i.test(text);
    if (p.workAuth === "us_citizen" || (pr && p.workAuth === "permanent_resident")) notes.push("Meets the citizenship rule");
    else if (p.workAuth === "needs_sponsorship" || (p.workAuth === "permanent_resident" && !pr)) { bad = never = true; notes.push(pr ? "Limited to US citizens and permanent residents" : "Limited to US citizens"); }
    else checks.push(pr ? "Limited to US citizens and permanent residents" : "Requires US citizenship");
  } else if (/\b(not|unable to|cannot|does not|don't|doesn't)[^.]{0,40}sponsor/i.test(text)) {
    if (p.workAuth === "needs_sponsorship") { bad = never = true; notes.push("Doesn't offer visa sponsorship"); }
    else if (!p.workAuth) checks.push("Doesn't offer visa sponsorship");
  }
  if (!bad && !positive && !checks.length) checks.push("Class-year requirements aren't stated");
  return { state: bad ? "ineligible" : positive && !checks.length ? "eligible" : "uncertain", notes, checks, wait: bad && !never && waits.every(Boolean) ? Math.max(0, ...waits) : 0 };
}
/** `soft` marks a date a posting would like rather than needs. */
export function gradRange(all: string): { from: string; to: string; label: string; soft: boolean } | null {
  // What an earlier edition asked for isn't what this one asks for.
  const text = all.split(/(?<=[.;!?])\s+|\n+/).filter((x) => !/\b20\d\d (?:[\w-]+ ){0,2}edition\b|\blast year|\bprevious(?:ly)?\b/i.test(x)).join("\n").replace(new RegExp(`\\b((?:spring|summer|fall|winter|${NAMES})[a-z]*\\.? 20\\d\\d) graduat(?:ion|es?)\\b`, "gi"), "graduating $1");
  for (const m of text.matchAll(/\bgraduat(?:e(?! (?:program|school|student|degree|stud(?:y|ies)|level|roles?|jobs?|scheme|opportunit|recruit|assistant|mentor|engineer|analyst|hire|position|certificate|course|intern))|ing|ion)\b[^.;\n]{0,110}/gi)) {
    const s = m[0];
    const pts = [...s.matchAll(new RegExp(`(?:\\b(spring|summer|fall|winter|${NAMES})[a-z]*\\.?(?:\\s+\\d{1,2})?\\s*,?\\s+(?:of\\s+)?)?\\b(20\\d\\d)\\b`, "gi"))];
    if (!pts.length) continue;
    const month = (w: string | undefined, end: boolean) => !w ? (end ? 12 : 1) : ({ spring: end ? 6 : 1, summer: end ? 9 : 5, fall: end ? 12 : 8, winter: end ? 12 : 11 } as Record<string, number>)[w.toLowerCase()] ?? MONTH[w.slice(0, 3).toLowerCase()]!;
    const a = pts[0]!, b = pts[pts.length - 1]!;
    const notBefore = /\bnot\s+$/i.test(text.slice(Math.max(0, m.index - 5), m.index)) && /^graduat\w+ (before|prior to)\b/i.test(s), later = notBefore || pts.length === 1 && /\b(or later|or after|onwards?|no earlier)\b/i.test(s), earlier = pts.length === 1 && /\b(or earlier|or before|no later|by)\b/i.test(s);
    const from = earlier ? "0000-00" : `${a[2]}-${pad(month(a[1], false))}`, to = later ? "9999-99" : `${b[2]}-${pad(month(b[1], true))}`;
    if (from > to) continue;
    const label = pts.length > 1 ? `${a[0].trim()} to ${b[0].trim()}` : `${a[0].trim()}${later ? " or later" : earlier ? " or earlier" : ""}`;
    const soft = /\b(?:prefer(?:red|ably|ence for|s)?|ideally)\s+(?:\w+\s+){0,2}$/i.test(text.slice(Math.max(0, m.index - 40), m.index)) || /^[^.;\n]{0,12}\b(?:is |are |strongly )*preferred\b/i.test(s.slice(b.index! + b[0].length));
    return { from, to, label, soft };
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
