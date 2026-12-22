// What makes one listing worth seeing before another, beyond topic and dates.
// Class year, travel help and location come from the posting's own words. Standing and "startup" also use
// the short hand-picked lists below. They're opinions, so edit them freely.
import { AREA, type Audience, type Profile, type Trait } from "../shared/model.ts";
import { orgKey } from "./normalize.ts";
import { classYears, gradRange, spellYears } from "./text.ts";

// ---------- hand-picked lists ----------

/** Matches a name or anything that starts with it, such as "Stanford CS". A leading = asks for the whole name, for words other companies share. */
const names = (s: string) => new RegExp(`^(?:${s.trim().split(/\s*[,\n]\s*/).map((n) => orgKey(n) + (n.startsWith("=") ? "$" : "(?: |$)")).join("|")})`);

/** The names that open the most doors in software, AI, quant, math and research. */
const TOP = names(`Google, DeepMind, =Apple, Microsoft, =Meta, Meta Platforms, Nvidia, Netflix, OpenAI, Anthropic, =Stripe, Databricks, Palantir, SpaceX, =Figma, =Notion, =Ramp, Airbnb, Waymo, Neuralink, Anduril
  Jane Street, Citadel, Citadel Securities, Two Sigma, Hudson River Trading, HRT, Jump Trading, Optiver, =IMC, IMC Trading, =SIG, Susquehanna, D. E. Shaw, DE Shaw, Five Rings, DRW, Bridgewater, Renaissance Technologies, =Radix, Radix Trading, Goldman Sachs
  =Cursor, =Anysphere, Perplexity, =Cognition, =Sierra, =Harvey, Physical Intelligence, Thinking Machines, Kleiner Perkins, Y Combinator, =Neo, Scale AI, =Modal, Modal Labs, Mercor
  Massachusetts Institute of Technology, MIT, Stanford, Harvard, Princeton, Yale, SUMRY, Caltech, California Institute of Technology, Carnegie Mellon, CMU, University of California Berkeley, UC Berkeley, University of Chicago, UChicago
  NASA, NIST, NIH, National Institutes of Health, DOE, Cold Spring Harbor, PCMI, Institute for Advanced Study, Argonne, Lawrence Berkeley, Lawrence Livermore, Los Alamos, PROMYS, CERN`);
const STRONG = names(`Amazon, =Tesla, =Uber, LinkedIn, Adobe, Salesforce, Bloomberg, Coinbase, Robinhood, Datadog, Cloudflare, Snowflake, Roblox, Pinterest, Reddit, =Discord, DoorDash, Instacart, =Lyft, =Block, =Square, Spotify, Dropbox, =Twitch, Duolingo, Khan Academy, AMD, =Intel, Qualcomm, IBM Research
  Akuna, Virtu, Tower Research, Point72, Old Mission, Flow Traders, Squarepoint, Chicago Trading, =CTC, Belvedere, Headlands, XTX, WorldQuant, =Millennium, Millennium Management, AQR, BlackRock, Morgan Stanley, JPMorgan, JP Morgan, Blackstone
  =Etched, =Exa, Baseten, =Decagon, Replit, =Figure, Figure AI, Lightmatter, Kalshi, Polymarket, =Cohere, =Mistral, Mistral AI, Hugging Face, Together AI, LangChain, =Linear, Vercel, Supabase, =Brex, =Mercury, Rippling, =Plaid, Verkada, Zoox, =Crusoe, =Pika, =Runway, ElevenLabs
  =Columbia, Columbia University, Cornell, University of Pennsylvania, UPenn, Brown University, Dartmouth, =Duke, Duke University, Johns Hopkins, JHU, Northwestern, William Marsh Rice, Rice University, University of Michigan, University of Washington, Georgia Institute of Technology, Georgia Tech, University of Illinois, UIUC, University of Texas at Austin, University of California Los Angeles, UCLA, University of California San Diego, UC San Diego, Harvey Mudd, Williams College, =Emory, Emory University, Oak Ridge, Sandia, Fermi, Brookhaven, Fields Institute, Allen Institute, Broad Institute, Metaculus, MLH, Mathily, Polymath`);
const NOT_THEM = /^(citadel military|google fiber|yale (new haven|lock|appliance)|stanford health)/;

/** Venture-backed companies small enough that an intern matters. Giants such as Stripe or SpaceX aren't counted. */
const STARTUP = names(`=Figma, =Notion, =Ramp, =Cursor, =Anysphere, Perplexity, =Cognition, =Sierra, =Harvey, Physical Intelligence, Thinking Machines, =Modal, Modal Labs, Mercor, =Etched, =Exa, Baseten, =Decagon, Replit, =Figure, Figure AI, Lightmatter, Kalshi, Polymarket, Novig, =Cohere, =Mistral, Mistral AI, Hugging Face, Together AI, LangChain, =Linear, Vercel, Supabase, =Brex, =Mercury, Rippling, =Plaid, Verkada, =Crusoe, =Pika, =Runway, ElevenLabs, =Suno, Neuralink, =HUD, Eight Sleep, Benchling, Greptile, Browserbase, =Fireworks, Fireworks AI, =Lambda, Lambda Labs, =Pinecone, =Clay, =Vanta, =Retool, =Warp, =Watershed, =Abridge, OpenEvidence, Hebbia, =Rogo, Reflection AI, =Sesame, =Skild, World Labs, Luma AI, Prime Intellect, Normal Computing, Saronic, =Hadrian, =Zipline, Skydio, Truveta, Sigma Computing, =Cresta, =Glean, Kleiner Perkins, Y Combinator, =Neo
  Moloco, Bedrock Robotics, CodeRabbit, =Superhuman, Scout AI, Parspec, Hypercubic, Kira Learning, Echo Neurotechnologies, Tahoe Therapeutics, Gecko Robotics, =onepot, Forward Networks`);
const SAYS_STARTUP = /\b(early[- ]stage (startup|start-up|company)|seed[- ]stage|pre[- ]seed|series [abc]\b(?! (notes|shares))|founding (engineer|team|intern)|(?:backed by|part of|in|by) (?:y combinator|yc\b)|yc [swfx]\d\d|we(?:'re| are) an? (?:[\w-]+ ){0,3}(?:startup|start-up)|venture[- ]backed (startup|start-up|company)|at (?:our|a) (?:[\w-]+ )?start-?up)\b/i;

// ---------- reading a listing ----------

/** 2 for the best-known names, 1 for strong ones, 0 when there's no opinion. */
export function standingOf(org: string, title = ""): 0 | 1 | 2 {
  const o = orgKey(org || title);
  if (!o || NOT_THEM.test(o)) return 0;
  return TOP.test(o) ? 2 : STRONG.test(o) ? 1 : 0;
}

export const isStartup = (org: string) => STARTUP.test(orgKey(org));

const NO = /\b(no|not|without|unable|cannot|can't|don't|doesn't|isn't|aren't|excludes?|excluding|own|limited|n't)\b/i;
/** True when a phrase appears somewhere that isn't also saying no. */
const says = (text: string, re: RegExp) => text.split(/(?<=[.;!?)])\s+|\n+|[()]/).some((s) => { const m = re.exec(s); return !!m && !NO.test(s.slice(Math.max(0, m.index - 45), m.index + m[0].length + 22)); });
const TRAVEL = /\b(?:(?:cover|reimburse|pay for)(?:s|d|ing)? (?:[\w-]+,? ){1,4}(?:travel|flights?|airfare)(?= costs?| expenses?| to\b| for\b|[,.;)]|$)|(?:travel|flights?|airfare)(?:,? (?:and|or|\+|&) (?:\w+ ?){1,2}|, [\w ,+&]{2,40})? (?:is |are |will be |costs? |expenses? )*(?:covered|paid|reimbursed|provided|included|stipends?|support|allowance|assistance)|(?:cover|reimburse|pay for|provide|include|offer)(?:s|d|ing)?(?: (?:all|your|the|round[- ]trip|for|of))* (?:travel|flights?|airfare)|fly you (?:out|in|to)|all[- ]expenses?[- ]paid|expenses (?:are )?(?:covered|paid)|fully[- ]paid (?:trip|visit)|travel \+ (?:hotel|housing|accommodation) covered|travel(?: costs?)? (?:to and from|to|for) [^.]{0,40}(?:covered|paid|reimbursed))/i;
const HOUSING = /\b(?:(?:cover|reimburse|pay for)(?:s|d|ing)? (?:[\w-]+,? ){1,4}(?:housing|accommodations?|lodging|hotels?)(?= costs?| expenses?| for\b|[,.;)]|$)|(?:housing|accommodations?|lodging)(?:,? (?:and|or|\+|&) (?:\w+ ?){1,2}|, [\w ,+&]{2,40})? (?:is |are |will be |costs? )*(?:covered|paid|provided|included|stipends?|support|allowance|assistance|benefits?|help|subsid\w+)|(?:cover|provide|include|offer|subsidize)(?:s|d|ing)?(?: (?:all|your|the|free|summer|intern|corporate|company))* (?:housing|accommodations?|lodging)|(?:corporate|free|intern|company|subsidized) housing|room (?:and|&|\+) board|(?:dorm|hotel)[^.]{0,20}(?:covered|provided|paid|free)|free (?:dorm|room))/i;
const MOVING = /\b(?:relocation (?:is |costs? |expenses? )*(?:assistance|stipends?|support|packages?|bonus(?:es)?|help|provided|covered|offered|available|allowance|benefits?|reimburse\w*)|(?:cover|provide|offer|include|assist with|help with|support)(?:s|d|ing)?(?: (?:all|your|the|for))* relocat\w+)/i;
/** Travel, housing or moving help the listing says it gives. `pay` is a pay line, where the bare words are enough. */
export function helpIn(text: string, pay = ""): Trait[] {
  const out: Trait[] = [];
  if (says(text, TRAVEL) || says(pay, /\b(travel|airfare|flights?|expenses covered|fully paid trip)\b/i)) out.push("travel");
  if (says(text, HOUSING) || says(pay, /\b(housing(?! page)|hotels?|dorm|room (and|&) board|accommodations?|lodging)\b/i)) out.push("housing");
  if (says(text, MOVING) || says(pay, /\brelocation\b/i)) out.push("relocation");
  return out;
}

const BAY = /\b(san francisco|bay area|silicon valley|palo alto|mountain view|menlo park|san mateo|redwood city|san jos[eé]|sunnyvale|santa clara|berkeley|oakland|foster city|cupertino|fremont|burlingame|emeryville|san bruno|san carlos|stanford, ca)\b/i;
const US = /\b(united states|u\.?s\.?a?|remote|nationwide)\b|,\s*(A[LKZR]|C[AOT]|D[CE]|FL|GA|HI|I[DLNA]|K[SY]|LA|M[EDAINSOT]|N[EVHJMYCD]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[TA]|W[AVIY])\b|\b(new york|nyc|san francisco|chicago|boston|seattle|austin|los angeles|washington|denver|atlanta|philadelphia|houston|dallas|miami|california|texas)\b/i;
const ABROAD = /\b(london|united kingdom|u\.?k|england|scotland|wales|bristol|manchester|edinburgh|ireland|dublin|canada|toronto|vancouver|montr[eé]al|waterloo|ontario|paris|france|germany|berlin|munich|amsterdam|netherlands|belgium|brussels|singapore|hong kong|shanghai|beijing|shenzhen|china|taiwan|taipei|india|bangalore|bengaluru|hyderabad|gurgaon|gurugram|mumbai|pune|delhi|gift city|tokyo|japan|korea|seoul|sydney|melbourne|australia|new zealand|poland|warsaw|gda[nń]sk|krak[oó]w|zurich|geneva|switzerland|spain|madrid|barcelona|portugal|lisbon|italy|milan|serbia|belgrade|romania|bucharest|bulgaria|sofia|sweden|stockholm|denmark|copenhagen|norway|oslo|finland|helsinki|iceland|reykjav[ií]k|estonia|ukraine|turkey|israel|tel aviv|dubai|uae|united arab emirates|qatar|doha|saudi|egypt|nigeria|kenya|south africa|brazil|s[aã]o paulo|mexico|argentina|colombia|chile|vietnam|philippines|malaysia|indonesia|thailand|emea|apac|europe|asia|latam)\b/i;
export const isAbroad = (location: string, title = "") => (US.test(location) ? false : ABROAD.test(location) || (!location && ABROAD.test(title)));

/** "under" is aimed at first-years, alone or with sophomores. "soph" is for sophomores alone. "open" takes first-years along with others. */
export function audienceOf(title: string, raw: string, today: string): Audience {
  // Being on a list for underclassmen means they can apply. It takes the program's own words to say it's only for them.
  const listed = "Listed for underclassmen.", text = raw.replace(listed, "");
  return readAudience(title, text, today) || (text !== raw ? "open" : "");
}
function readAudience(title: string, text: string, today: string): Audience {
  const head = spellYears(title), all = spellYears(`${title}. ${text}`);
  if (/\bunderclass(men|man|women|person|students?)?\b/i.test(all)) return "under";
  const only = (first: boolean) => (first ? "under" : "soph");
  if (/\b(freshm[ae]n|first[- ]years?|sophomores?)\b/i.test(head) && !/\b(juniors?|seniors?|third[- ]years?|all years)\b|first[- ]year (mba|ph\.?d|associate|analyst|law|medical|graduate)/i.test(head)) return only(/freshm|first[- ]year/i.test(head) || classYears(all).years.includes("first-year"));
  if (/\b(all|any) (?:class |undergraduate )?(?:years?|undergraduates?|class standings?)\b/i.test(all)) return "open";
  const { years, orAbove, soft } = classYears(all), first = years.includes("first-year");
  if (years.length && years.every((y) => y === "first-year" || y === "sophomore")) return orAbove || soft ? (first ? "open" : "") : only(first);
  if (first) return "open";
  const g = gradRange(all);
  if (g) {
    // First-years this school year finish three springs after the coming one.
    const end = +today.slice(0, 4) + (+today.slice(5, 7) >= 7 ? 1 : 0), mine = `${end + 3}-05`;
    if (g.from > `${end + 1}-08`) return only(g.to >= `${end + 3}-01`);
    if (g.from <= mine && mine <= g.to) return "open";
  }
  return "";
}

export interface Signals { audience: Audience; traits: Trait[]; standing: 0 | 1 | 2 }
export function signalsOf(d: { title: string; organization: string; text: string; location: string; compensation: string; category?: string }, today: string): Signals {
  const traits: Trait[] = [];
  if (d.category === "startup" || isStartup(d.organization) || (standingOf(d.organization) < 2 && SAYS_STARTUP.test(d.text))) traits.push("startup");
  if (BAY.test(d.location) || /\bSF\b/.test(d.location)) traits.push("sf");
  return { audience: audienceOf(d.title, d.text, today), standing: standingOf(d.organization, d.title), traits: [...traits, ...helpIn(d.text, d.compensation)] };
}

/** Technical words in a title that is really a business role, such as "Sales data analyst". */
export const SIDE_ROLE = /\b(sales|marketing|brand|accounting|accountant|treasury|tax|audit|payroll|loyalty|human resources|hr|people (team|ops|operations)|recruit(ing|er|ment)|talent|procurement|sourcing|customer|merchandising|supply chain|legal|counsel|communications|writer|content design|collections|corporate finance|compliance|facilities|operations|ops|production|technician)\b/i;
const GRAD = /\b(ph\.?\s?d|doctoral|postdoc\w*|masters|mba|j\.?d|(research|applied) scientist|resident|residency|new[- ]grad\w*)\b|\bmaster[’']s\b/i;
/** Fields other than software, AI, math, and trading. A word from your own interests or skills always wins. */
const OFF_TRACK = /\b(mechanical|electrical|electronics?|analog|rf|battery|optical|optics|photonics?|chemical|chemistry|civil|structural|environmental|manufacturing|materials|asic|vlsi|si\/pi|pcb|datapath|fpga|design verification|verification|package layout|wireless|systems engineer(?:ing)?|camera systems|integration & test|test engineer(?:ing)?|sustainability|power systems?|thermal|aerospace|propulsion|avionics|quality|industrial|mechatronics|hardware|silicon|circuits?|semiconductor|neuroengineer|biomedical|biology|clinical|surgery|law|legal|health|medicine|medical|nursing|education|externship|coastal|(product|graphic|visual|ux|ui|brand|interaction) design(er)?|design (fellow|intern)|technical support|community manager)\b/i;
const OFF_SEASON = /\b(winter|spring|fall|autumn|off[- ]cycle|co-?op|year at|gap year|part[- ]time|\d+[- ]months?|\d+ ?hrs?)\b/i;
/** Why a role isn't realistic for an undergraduate looking for a summer, judged from its title, place and season. Empty when it's worth a look. */
export function outOfReach(d: { title: string; location: string; season: string; category: string; type?: string; audience: Audience }, p: Profile): string {
  const grad = p.year === "masters" || p.year === "phd", mine = [...p.interests, ...p.skills].map((x) => x.toLowerCase().trim()).filter(Boolean), off = d.title.match(OFF_TRACK)?.[0]?.toLowerCase();
  if (!grad && GRAD.test(d.title) && !/\b(b\.?s|bachelor\w*|undergrad\w*)\b/i.test(d.title)) return "Usually for PhD or master's students";
  if (SIDE_ROLE.test(d.title)) return "Business role";
  if (off && !mine.some((x) => x.includes(off) || off.includes(x)) && !/\b(software|machine learning|data scien\w+|statistic\w*|quant\w*)\b/i.test(d.title)) return "Outside your field";
  if (/\b(part[- ]time|\d+ ?hrs?\b|contract student)/i.test(d.title)) return "Part-time during the year";
  const when = `${d.title} ${d.season}`;
  if (d.type !== "program" && d.audience !== "under" && OFF_SEASON.test(when) && !/summer/i.test(when) && !p.seasons.includes(d.season)) return "Not a summer role";
  if (isAbroad(d.location, d.title) && !p.locations.some((l) => d.location.toLowerCase().includes(l.toLowerCase()))) return "Outside the US";
  return "";
}
/** Real pay counts for something, and working for free counts against. */
export const payScore = (pay: string) => (/\b(unpaid|no pay|no prize money|volunteer)\b|^free\b/i.test(pay) ? -12 : /\$\s?\d/.test(pay) ? 5 : /\b(paid|stipend|funded)\b/i.test(pay) ? 3 : 0);

/** How much the signals are worth. Discover and your own list share it, so both agree on what comes first. */
export function quality(s: Signals & { abroad?: boolean }, p: Profile): number {
  const early = !p.year || p.year === "first-year" || p.year === "sophomore", help = s.traits.some((t) => AREA.help.includes(t));
  return s.standing * 9 + (early && s.audience ? { under: 14, open: 5, soph: p.year === "sophomore" ? 14 : 0 }[s.audience] : 0)
    + (s.traits.includes("startup") ? (p.topics.startup ?? 0) * 4 : 0) + (help ? 6 : 0) + (s.traits.includes("sf") ? 8 : 0) - (s.abroad ? 34 : 0);
}
const HELP_WORDS: Partial<Record<Trait, string>> = { travel: "travel", housing: "housing", relocation: "moving costs" };
export const helpText = (traits: Trait[]) => { const w = traits.flatMap((t) => HELP_WORDS[t] ?? []); return w.length ? `helps with ${w.length > 2 ? `${w.slice(0, -1).join(", ")} and ${w.at(-1)}` : w.join(" and ")}` : ""; };
