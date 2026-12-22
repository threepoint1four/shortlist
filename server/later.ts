// Roles you're too early for: when you'd fit, and which saved items are waiting for that year.
import type { Profile } from "../shared/model.ts";
import { seasonPast } from "./normalize.ts";
import { COLLEGE_YEARS, usualGraduation } from "./text.ts";

/** Strong enough for Best picks. Too early listings are scored as if it were already your year, then moved this far down so no other list shows them. */
export const PICK_SCORE = 41, EARLY = 1000;
/** Good roles that only time rules out. A posting that has come down stays, because the role usually returns next year. It goes once there's one you can apply to, or the role is on your list. */
export const TOO_EARLY = `state IN ('new','gone') AND fits<>'' AND weak='' AND score>=${PICK_SCORE - EARLY} AND COALESCE(similar_id,'') NOT LIKE 'opp:%' AND org_key NOT IN (SELECT org_key FROM discoveries WHERE feedback='hide_org' AND state='dismissed') AND NOT EXISTS (SELECT 1 FROM discoveries n WHERE n.org_key=discoveries.org_key AND n.role_key=discoveries.role_key AND n.state IN ('new','snoozed') AND n.eligibility<>'ineligible' AND n.weak='') AND NOT EXISTS (SELECT 1 FROM opportunities o WHERE o.org_key=discoveries.org_key AND o.org_key<>'' AND o.role_key=discoveries.role_key)`;
/** Saved items held for a later year. The date that brings them back is what marks them, so removing it or starting the application lets go. */
export const WAITING = "status='watching' AND availability='upcoming' AND archived_at IS NULL AND EXISTS (SELECT 1 FROM events e WHERE e.opportunity_id=opportunities.id AND e.source='later' AND e.done_at IS NULL)";

/** The year a school year ends in. It turns over in July. */
const schoolYear = (day: string) => +day.slice(0, 4) + (+day.slice(5, 7) >= 7 ? 1 : 0);
/** The summer that postings without a season are hiring for. */
export const summerFor = (day: string) => `Summer ${schoolYear(day)}`;
/** The August before, when next summer's postings start to appear. */
export const backFor = (season: string) => `${+season.slice(-4) - 1}-08-01`;

/** The season you'd fit, `wait` years on. Empty if you'd have graduated by then. */
export function fitsIn(season: string, wait: number, p: Profile, day: string): string {
  if (!wait) return "";
  const [, term, y] = (/^(Winter|Spring|Summer|Fall) (20\d\d)$/.exec(season) ?? /^(Summer) (\d+)$/.exec(summerFor(day)))!, year = +y! + wait;
  const starts = `${year}-${{ Winter: "01", Spring: "01", Summer: "06", Fall: "09" }[term as "Fall"]}`, done = /^\d{4}-\d{2}$/.test(p.graduation) ? p.graduation : `${usualGraduation(p.year, day)?.year ?? 0}-05`;
  return starts <= done && !seasonPast(`${term} ${year}`, day) ? `${term} ${year}` : "";
}
/** You, `n` years from now. */
export const older = (p: Profile, n: number): Profile => ({ ...p, year: COLLEGE_YEARS[COLLEGE_YEARS.indexOf(p.year) + n] ?? p.year });
/** You when a posting was last seen, so one that came down last year still means the same season. Null if you weren't in college yet. */
export function youThen(p: Profile, then: string, day: string): Profile | null {
  const at = COLLEGE_YEARS.indexOf(p.year), n = at - (schoolYear(day) - schoolYear(then));
  return at < 0 ? p : n < 0 ? null : { ...p, year: COLLEGE_YEARS[n]! };
}
/** The class year your graduation date points to, from August on. Empty if it can't tell. */
export function yearByDate(p: Profile, day: string): Profile["year"] {
  if (!/^\d{4}-\d{2}$/.test(p.graduation) || !COLLEGE_YEARS.includes(p.year)) return "";
  const end = (d: string) => +d.slice(0, 4) + (+d.slice(5, 7) >= 8 ? 1 : 0);
  return COLLEGE_YEARS[3 - (end(p.graduation) - end(day))] ?? "";
}
/** "Software Engineer Intern - Summer 2027" without the year, since next time it will have another. */
export function undated(title: string): string {
  const t = title.replace(/\s*[-–—,|:]?\s*[([]?\s*(?:(?:winter|spring|summer|fall|autumn)\s*(?:of\s+)?['’]?(?:20)?\d\d\b|20\d\d\s+(?:winter|spring|summer|fall|autumn)|\b20\d\d\b)\s*[)\]]?\s*/gi, " ").replace(/^[\s\-–—,|:]+|[\s\-–—,|:(]+$/g, "").replace(/\s{2,}/g, " ").replace(/\s+([:,;)])/g, "$1");
  return t.length > 5 && !/\bclass of$|\bclass of \w/i.test(t) ? t : title;
}
