// A separate, made-up tracker for trying things out: npm run demo
// It lives in data/demo, never touches your real data, and makes no outside requests on its own.
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const DEMO_PASSWORD = "demo-shortlist-2027", dir = resolve(process.env.DEMO_DIR || "data/demo"), port = process.env.PORT || "4174";
Object.assign(process.env, { DATA_DIR: dir, PORT: port, HOST: "127.0.0.1", APP_ORIGIN: `http://localhost:${port}`, SHORTLIST_DEMO: "1", EMAIL_TRANSPORT: "file", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", ANTHROPIC_API_KEY: "", BRAVE_API_KEY: "", SMTP_URL: "" });
for (const f of ["shortlist.db", "shortlist.db-wal", "shortlist.db-shm"]) rmSync(join(dir, f), { force: true });
mkdirSync(dir, { recursive: true });

const { run, insert } = await import("../server/db.ts"), { openDb } = await import("../server/open.ts"), { loadConfig } = await import("../server/config.ts"), { hashPassword } = await import("../server/crypto.ts"), { saveSettings, DEFAULTS } = await import("../server/settings.ts");
const O = await import("../server/opps.ts"), { ingest, rescore } = await import("../server/discovery.ts"), { ingestEmail } = await import("../server/gmail.ts"), { addDays, todayIn } = await import("../shared/dates.ts");
const { runReminders } = await import("../server/notify.ts");
type Ctx = import("../server/context.ts").Ctx;

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646, pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!, chance = (p: number) => rnd() < p;
const db = openDb(join(dir, "shortlist.db")), ctx: Ctx = { db, config: loadConfig(), now: () => new Date(), fetch: async () => { throw new Error("offline"); }, googleFetch: fetch, mail: { ready: false, label: "", async send() {} }, ai: null, sleep: async () => {}, kick: () => {} };
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone, day = todayIn(tz), y = +day.slice(0, 4) + (+day.slice(5, 7) >= 9 ? 1 : 0), S = `Summer ${y}`, F = `Fall ${y}`, N = `Summer ${y + 1}`, d = (n: number) => addDays(day, n);
insert(db, "account", { id: 1, password_hash: await hashPassword(DEMO_PASSWORD), created_at: new Date().toISOString() });
saveSettings(db, { timezone: tz, discoveryEnabled: false, profile: { ...DEFAULTS.profile, school: "Example University", year: "first-year", graduation: `${y + 3}-05`, interests: ["machine learning", "combinatorics", "systems"], skills: ["Python", "C++"], seasons: [S], workAuth: "us_citizen" } });
run(db, "INSERT INTO settings VALUES ('sources_seeded','true')");

const ORGS = ["Northwind", "Halcyon Robotics", "Fernbank Labs", "Kestrel Capital", "Bluepeak", "Marlowe Analytics", "Tidewater AI", "Orchard Systems", "Vantage Point Trading", "Lumen Health", "Copperline", "Ridgeway", "Solstice Energy", "Paperbark", "Quillon", "Harborlight", "Meridian Maps", "Juniper Street", "Cobalt Forge", "Ashgrove University", "Lakemont College", "Wexford Institute", "Pinehurst State", "Brightwater Institute of Technology", "Institute for Advanced Computation and Mathematical Sciences"];
const ROLES = { software: ["Software Engineering Intern", "Backend Engineering Intern", "Infrastructure Intern", "Mobile Engineering Intern", "Early Career Program, Distributed Storage and Developer Productivity Platform Engineering"], ai_ml: ["Machine Learning Intern", "Applied Research Intern", "Data Science Intern", "Computer Vision Intern"], startup: ["Founding Engineer Intern", "Product Engineering Intern"], quant: ["Quantitative Trading Intern", "Quantitative Research Intern", "Trading Insight Days"], reu: ["Combinatorics REU", "Robotics REU", "Computational Biology REU", "Interdisciplinary Research Experience for Undergraduates in Trustworthy, Reliable, and Human-Centered Machine Learning Systems"], summer: ["Summer Research Program", "Summer Institute in Statistics"], math: ["Directed Reading Program", "Number Theory Workshop"], fellowship: ["Undergraduate Research Fellowship", "Public Interest Technology Fellowship"], competition: ["Modeling Competition", "Datathon"], university: ["Course Assistant", "Research Assistant Pool"] } as const;
const used = new Set<string>();
const add = (x: Parameters<typeof O.createOpp>[1]) => O.createOpp(ctx, x, "manual", false);
const make = (status: string, n: number) => { for (let i = 0; i < n; i++) {
  const category = pick(Object.keys(ROLES) as (keyof typeof ROLES)[]), title = pick(ROLES[category]), organization = pick(ORGS), season = chance(0.7) ? S : chance(0.5) ? F : chance(0.5) ? N : "Ongoing", key = title + organization + season;
  if (used.has(key)) { i--; continue; } used.add(key);
  const active = ["interested", "planning", "applying", "drafting"].includes(status), sent = !["saved", "watching", "interested", "planning", "applying", "drafting", "skipped"].includes(status);
  const id = add({ title, organization, category, season, status, priority: chance(0.1) ? "starred" : chance(0.12) ? "low" : "normal", url: `https://example.com/${encodeURIComponent(organization.toLowerCase().replace(/ /g, "-"))}/${used.size}`, availability: status === "watching" ? "upcoming" : chance(0.2) ? "rolling" : "open", eligibilityState: chance(0.4) ? "eligible" : "uncertain", location: pick(["New York, NY", "Boston, MA", "San Francisco, CA", "Remote", "Chicago, IL"]), ...(sent && (chance(0.8) ? { appliedOn: d(-5 - Math.floor(rnd() * 80)) } : { appliedUnknown: true })) });
  if (chance(active ? 0.75 : 0.45)) O.saveEvent(ctx, id, { type: status === "watching" ? "opening" : "deadline", date: d(active ? 9 + Math.floor(rnd() * 80) : -10 + Math.floor(rnd() * 120)), confirmed: chance(0.65) });
  if (active && chance(0.35)) { O.saveTask(ctx, id, { title: pick(["Tailor resume", "Draft the short answers", "Request transcript", "Read two recent papers"]), due: d(6 + Math.floor(rnd() * 30)) }); if (chance(0.4)) O.saveTask(ctx, id, { title: "Ask for a reference", due: d(10 + Math.floor(rnd() * 20)) }); }
  if (sent && chance(0.2) && ["applied", "awaiting"].includes(status)) O.saveEvent(ctx, id, { type: "follow_up", date: d(4 + Math.floor(rnd() * 25)), confirmed: true });
} };
db.transaction(() => {
  for (const [s, n] of [["saved", 232], ["watching", 24], ["interested", 22], ["planning", 9], ["applying", 58], ["drafting", 4], ["applied", 44], ["awaiting", 7], ["assessment", 3], ["interview", 2], ["rejected", 58], ["withdrawn", 9], ["declined", 4], ["skipped", 38], ["accepted", 2], ["completed", 8]] as const) make(s, n);

  const a = add({ title: "Discrete Mathematics REU", organization: "Lakemont College", category: "reu", type: "program", season: S, status: "applying", priority: "starred", url: "https://example.com/lakemont-reu", eligibilityState: "eligible", availability: "open", compensation: "$6,000 stipend plus housing", location: "Lakemont, MN" });
  O.saveEvent(ctx, a, { type: "deadline", date: d(12), time: "17:00", confirmed: true }); O.saveEvent(ctx, a, { type: "recommendation", date: d(8), confirmed: true }); O.saveEvent(ctx, a, { type: "follow_up", date: d(26), note: "Check in with the program office", confirmed: true });
  O.saveTask(ctx, a, { title: "Ask Professor Ito for a reference", due: d(1) }); O.saveTask(ctx, a, { title: "Finish the research statement", due: d(6) }); O.saveTask(ctx, a, { title: "Submit the form", due: d(11), kind: "apply" }); O.saveTask(ctx, a, { title: "Request transcript", done: true });
  insert(db, "links", { id: "demo-link", opportunity_id: a, label: "Research statement draft", url: "https://docs.google.com/document/", kind: "draft", created_at: new Date().toISOString() });
  const i = add({ title: "Machine Learning Intern", organization: "Tidewater AI", category: "ai_ml", season: S, status: "interview", appliedOn: d(-30), url: "https://example.com/tidewater-ml" }); O.saveEvent(ctx, i, { type: "interview", date: d(2), time: "14:30", confirmed: true, note: "Technical, one hour" });
  const o = add({ title: "Coding assessment, Trading Intern", organization: "Kestrel Capital", category: "quant", season: S, status: "assessment", appliedOn: d(-18), url: "https://example.com/kestrel-trading" }); O.saveEvent(ctx, o, { type: "assessment", date: d(4), confirmed: true });
  const c = add({ title: "Graph learning group", organization: "Ashgrove University", category: "research", type: "outreach", season: "Ongoing", status: "contacted", professor: "Professor Okafor", lab: "Graph Learning Lab", interests: "Sampling methods for large graphs", appliedUnknown: true }); O.saveEvent(ctx, c, { type: "follow_up", date: d(0), confirmed: true });
  for (const [prof, lab] of [["Professor Lindqvist", "Program Synthesis Group"], ["Professor Adeyemi", "Computational Topology Lab"], ["Professor Marsh", "Human-Robot Interaction Lab"]]) add({ title: lab!, organization: pick(ORGS.slice(19)), category: "research", type: "outreach", season: "Ongoing", status: "interested", professor: prof, lab });
  add({ title: "Discrete Mathematics REU", organization: "Lakemont College", category: "reu", type: "program", season: N, status: "watching", url: "https://example.com/lakemont-reu", availability: "upcoming" });

  insert(db, "sources", { id: "demo", kind: "rss", label: "Demo listings", config: "{}", enabled: 0, last_checked_at: new Date().toISOString(), last_success_at: new Date().toISOString(), last_count: 40, created_at: new Date().toISOString() });
  const item = (n: number, x: object) => ({ externalId: `x${n}`, title: "", organization: "", url: `https://example.com/new/${n}`, category: "software", type: "role", season: S, availability: "open", postedAt: d(-Math.floor(rnd() * 20)), ...x }) as any;
  ingest(ctx, { id: "demo", last_count: 0, label: "Demo listings" }, [
    item(1, { title: "Machine Learning Research Intern", organization: "Sablewood", category: "ai_ml", availability: "rolling", description: "Open to first-years and sophomores. Python required.", compensation: "$48 per hour", location: "Boston, MA" }),
    item(2, { title: "Summer Combinatorics Program", organization: "Hartwell College", category: "math", type: "program", description: "Open to all class years. Applicants need two letters of recommendation. Topics include combinatorics.", deadline: d(24), deadlineConfirmed: true }),
    item(3, { title: "Systems Engineering Intern", organization: "Granite Peak", description: "Work on systems in C++.", location: "Remote" }),
    item(4, { title: "First-Year Trading Program", organization: "Alder & Finch", category: "quant", type: "program", description: "Open to first-years. Limited to US citizens or permanent residents.", deadline: d(9), deadlineConfirmed: true }),
    item(5, { title: "Software Engineering Intern", organization: "Brightloop", location: "San Francisco, CA", compensation: "$9,000 per month", description: "We are an early-stage startup backed by Y Combinator. We provide a housing stipend and cover travel to San Francisco. Python required." }),
    item(6, { title: "Founding Team Intern", organization: "Pocketwise", category: "startup", location: "San Francisco, CA", description: "Seed-stage company. Relocation assistance is available. All undergraduates are welcome." }),
    item(7, { title: "Early Insight Days", organization: "Kestrel Capital", category: "quant", type: "program", location: "Chicago, IL", description: "For first-year and sophomore students only. Travel and hotel are covered.", deadline: d(20), deadlineConfirmed: true }),
    item(8, { title: "Sophomore Research Scholars", organization: "Hartwell College", category: "research", type: "program", location: "Boston, MA", description: "Open to sophomores only.", deadline: d(40) }),
    ...Array.from({ length: 36 }, (_, k) => { const category = pick(["software", "ai_ml", "quant", "research", "fellowship"] as const); return item(10 + k, { category, title: category === "research" ? "Research Assistant" : category === "fellowship" ? "Civic Technology Fellowship" : pick(ROLES[category as "software"]), organization: `${pick(["Alpine", "Beacon", "Cinder", "Dune", "Ember", "Flint", "Grove", "Harrow"])} ${pick(["Works", "Data", "Labs", "Dynamics", "Partners"])}`, description: pick(["", "Open to all class years.", "Applicants must be rising seniors.", "Python and systems experience helps."]), location: pick(["New York, NY", "Austin, TX", "Remote"]) }); }),
  ], false);
  rescore(ctx);
  insert(db, "runs", { id: "demo-run", kind: "discovery", slot: "demo", status: "done", started_at: new Date().toISOString(), finished_at: new Date().toISOString(), summary: "Loaded demo listings" });
  ingestEmail(ctx, { id: "demo1", from: "Sablewood Careers <no-reply@example.com>", subject: "Thank you for applying to Copperworks", body: "Thank you for applying to Copperworks. We have received your application for the Platform Engineering Intern position.", at: new Date(Date.now() - 2 * 864e5).toISOString() });
  ingestEmail(ctx, { id: "demo2", from: "Tidewater AI <talent@example.com>", subject: "Update on your application", body: "Thank you for your time. We're excited to extend you an offer for the Machine Learning Intern position at Tidewater AI.", at: new Date(Date.now() - 36e5).toISOString() });
})();
runReminders(ctx);
console.log(`Demo ready with ${db.prepare("SELECT COUNT(*) FROM opportunities").pluck().get()} opportunities. Password: ${DEMO_PASSWORD}`);
db.close();
if (!process.argv.includes("--seed-only")) await import("../server/index.ts");
