// Drives the published version in a real browser: npm run test:pages (run npm run build:pages first).
// It serves dist-pages the way GitHub Pages does, with made-up listings and a stand-in for GitHub, so nothing real is touched.
// Set BROWSER=webkit to use the engine behind Safari, and SHOTS=folder to keep screenshots.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type BrowserContext, type Page } from "playwright-core";
import { servePages } from "./static.ts";

const parts = ["alone", "sync", "tabs", "look", "discover", "later", "dates"], part = process.env.E2E_PART, shots = process.env.SHOTS, safari = process.env.BROWSER === "webkit";
if (!part) {
  const began = performance.now(), codes: number[] = [], waiting = [...parts];
  // Each part drives its own browser, which keeps about two processors busy. More than that, and pages time out for no other reason.
  await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() / 2)) }, async () => { for (let E2E_PART = waiting.shift(); E2E_PART; E2E_PART = waiting.shift()) codes.push(await new Promise<number>((ok) => spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, E2E_PART }, stdio: "inherit" }).on("exit", (c) => ok(c ?? 1)))); }));
  console.log(`${codes.every((c) => !c) ? "All tests of the published version passed" : "Some tests of the published version failed"} in ${((performance.now() - began) / 1000).toFixed(1)} s`);
  process.exit(Math.max(...codes));
}
if (shots) mkdirSync(shots, { recursive: true });
const port = 4195 + parts.indexOf(part), base = `http://localhost:${port}/shortlist/`, dir = mkdtempSync(join(tmpdir(), "shortlist-pages-"));
let ok = 0, bad = 0;
async function step(name: string, work: () => Promise<string | void>) {
  try { const note = await work(); ok++; console.log(`pass  ${name}${note ? ` (${note})` : ""}`); }
  catch (e) { bad++; console.log(`FAIL  ${name}\n      ${(e as Error).message.split("\n").slice(0, 8).join("\n      ")}`); if (shots) for (const [i, p] of open.entries()) await p.screenshot({ path: join(shots, `fail-${part}-${bad}-${i}.png`) }).catch(() => {}); }
}
function check(x: unknown, why: string): asserts x { if (!x) throw new Error(why); }
const open: Page[] = [], problems: string[] = [];

// ---------- made-up listings ----------
const year = new Date().getFullYear() + (new Date().getMonth() >= 7 ? 1 : 0), S = `Summer ${year}`, soon = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const job = (n: number, title: string, organization: string, more: object = {}) => ({ id: `made-up-${String(n).padStart(8, "0")}`, externalId: `m${n}`, title, organization, url: `https://example.org/jobs/${n}`, category: "software", type: "role", season: S, location: "San Francisco, CA", compensation: "$50 per hour", description: "Open to all class years. You will build tools with Python.", availability: "open", postedAt: soon(-2), readAt: new Date().toISOString(), ...more });
let builtAt = new Date(Date.now() - 36e5).toISOString();
const items = [job(1, "Software Engineer Intern", "Lakemont"), job(2, "Machine Learning Intern", "Northwind", { category: "ai_ml" }), job(3, "First-Year Explorer Program", "Quillon", { type: "program", deadline: soon(12), deadlineConfirmed: true, description: "For first-years only. Travel and housing are covered." }), job(4, "Research Scientist Intern, PhD", "Halcyon", { description: "PhD students only." }), ...Array.from({ length: 40 }, (_, i) => job(10 + i, `Platform Intern ${i + 1}`, `Fernbank ${i + 1}`))];
const feed = () => ({ v: 1, builtAt, sources: [{ kind: "simplify", label: "Simplify internship list", config: {}, complete: true, checkedAt: builtAt, error: null, items }] });

// ---------- a stand-in for GitHub ----------
const KEY = "github_pat_made_up_for_tests_only";
const hub = { file: null as { text: string; sha: string } | null, n: 0, private: true, working: true, seen: new Set<string>() };
async function github(c: BrowserContext) {
  await c.route("https://api.github.com/**", async (r) => {
    const q = r.request(), path = new URL(q.url()).pathname, cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*, authorization", "access-control-allow-methods": "*" };
    const send = (status: number, body: unknown = {}) => r.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
    if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    hub.seen.add(path);
    if (!hub.working || q.headers().authorization !== `Bearer ${KEY}`) return send(401);
    if (path === "/repos/me/shortlist-data") return send(200, { private: hub.private });
    if (q.method() === "GET") return hub.file ? send(200, { sha: hub.file.sha, content: Buffer.from(hub.file.text).toString("base64") }) : send(404);
    const b = q.postDataJSON(); if ((b.sha ?? null) !== (hub.file?.sha ?? null)) return send(409);
    hub.file = { text: Buffer.from(b.content, "base64").toString(), sha: `s${++hub.n}` }; return send(200, { content: { sha: hub.file.sha } });
  });
}
/** A second device gets its own address, because Safari's test engine shares storage between profiles. */
const bases = new WeakMap<BrowserContext, string>(), at = (p: Page) => bases.get(p.context())!;
async function visit(browser: Browser, options: object = {}, second = false): Promise<{ c: BrowserContext; p: Page }> {
  const o = { viewport: { width: 1280, height: 820 }, reducedMotion: "reduce" as const, acceptDownloads: true, ...options };
  const c = safari ? await webkit.launchPersistentContext(mkdtempSync(join(dir, "profile-")), o) : await browser.newContext(o); bases.set(c, second ? base.replace(String(port), String(port + 10)) : base); await github(c); // Safari's engine keeps no files in a private window
  await c.route(/^https?:\/\/(?!localhost|127\.0\.0\.1|api\.github\.com)/, (r) => r.abort()); // nothing in these tests may reach the internet
  return { c, p: await tab(c) };
}
async function tab(c: BrowserContext) { const p = await c.newPage(); p.setDefaultTimeout(8000); open.push(p); p.on("pageerror", (e) => problems.push(e.message)); p.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_FAILED|wasm streaming compile failed|falling back to ArrayBuffer|asynchronously prepare wasm|loading sqlite3 module: RuntimeError: Aborted|^Aborted\(/.test(m.text()) && problems.push(m.text())); return p; }
const ready = (p: Page) => p.getByRole("heading", { name: "Apply next" }).waitFor({ timeout: 20_000 }), toast = (p: Page, t: string | RegExp) => p.locator(".toast", { hasText: t }).first().waitFor();
const go = async (p: Page, path: string) => { await p.goto(at(p) + path); await p.locator(".sidebar").waitFor({ state: "attached" }); await p.locator("[aria-busy=true]").waitFor({ state: "detached" }); };
const row = (p: Page, title: string) => p.locator(".row", { hasText: title }).first(), match = (p: Page, title: string) => p.locator(".match", { hasText: title }).first();
const link = async (p: Page) => { await go(p, "settings/sync"); await p.getByLabel("Repository").fill("me/shortlist-data"); await p.getByLabel("Key").fill(KEY); await p.getByRole("button", { name: "Connect" }).click(); await toast(p, "Connected"); };

cpSync("dist-pages", dir, { recursive: true });
const servers = await Promise.all([port, port + 10].map((n) => servePages(dir, n, "/shortlist/", { "listings/latest.json": () => JSON.stringify({ v: 1, builtAt, count: items.length }), "listings/listings.json": () => JSON.stringify(feed()) })));
const browser = safari ? await webkit.launch() : await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });

if (part === "later") {
  const kittiwake = job(400, `Trading Systems Intern - ${S}`, "Kittiwake", { description: `You will build tools with Python. Must be graduating in ${year + 1}.` }), petrel = job(401, "Sophomore Launch Program", "Petrel", { type: "program", description: "Current sophomores only. Travel and housing are covered." });
  items.push(kittiwake, petrel);
  const { p } = await visit(browser), tab = (name: string) => p.getByRole("button", { name, exact: true }), search = (t: string) => p.getByLabel("Search listings").fill(t), said = (t: string | RegExp) => p.locator(".filter-line", { hasText: t }).waitFor(), publish = async () => { builtAt = new Date().toISOString(); await go(p, "settings/sources"); await go(p, "discover"); };
  await p.goto(base); await ready(p); await go(p, "settings/profile"); await p.getByLabel("Class year").selectOption("first-year"); await p.getByRole("button", { name: "Save profile" }).click(); await toast(p, "Profile saved");
  await step("Searching Discover shows what's already on your list", async () => {
    await go(p, "discover"); await match(p, "Software Engineer Intern").getByRole("button", { name: /^Save / }).click(); await match(p, "Machine Learning Intern").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await match(p, "Machine Learning Intern").getByRole("button", { name: /^Applied: / }).waitFor(); await go(p, "discover");
    await search("lakemont"); await p.locator(".mine").getByRole("button", { name: "Saved: Software Engineer Intern. Open it" }).waitFor(); await p.getByText("No other listings match").waitFor();
    await search("intern northwind"); await p.locator(".mine").getByRole("button", { name: /^Applied \w{3} \d+: Machine Learning Intern/ }).click(); await p.locator("aside.detail").getByText("Northwind").first().waitFor(); await p.keyboard.press("Escape"); await search("fernbank 7"); await p.locator(".match").first().waitFor(); check((await p.locator(".mine").count()) === 0, "claimed something was on the list");
  });
  await step("Closing soon shows only listings with a near deadline", async () => { await go(p, "discover"); await p.getByRole("button", { name: "Closing soon, 1", exact: true }).click(); await said(/^1 closing within three weeks/); check((await p.locator(".match").count()) === 1, "more than one shown"); await match(p, "First-Year Explorer Program").waitFor(); await tab("Clear").click(); await said("picks worth a look"); });
  await step("What turned up since your last visit can be shown on its own", async () => {
    check((await p.locator(".match .new").count()) === 0, "everything was called new on the first visit");
    await go(p, "calendar"); await p.evaluate(() => { const last = new Date().toISOString(); localStorage.setItem("shortlist:visit", JSON.stringify({ last, since: last })); }); items.push(job(402, "Night Shift Compiler Intern", "Dunlin")); await publish();
    await match(p, "Night Shift Compiler Intern").locator(".new").waitFor({ timeout: 15_000 }); await p.getByRole("button", { name: /^New since/ }).click(); await said(/^1 new since/); check((await p.locator(".match").count()) === 1, "old listings were called new"); await tab("Clear").click();
  });
  await step("A notification opens its page here, not at another address", async () => {
    await go(p, "calendar"); await p.getByRole("button", { name: /^Notifications/ }).click(); await p.locator(".note", { hasText: "to look through" }).click(); await p.locator(".match").first().waitFor(); check(p.url() === `${base}discover`, `it went to ${p.url()}`);
  });
  await step("Too early sorts good roles by the summer you'd fit", async () => {
    await tab("Everything").click(); await said("best first"); await search("kittiwake"); await p.getByText("1 more match is for students further along").waitFor(); await p.getByRole("button", { name: "See Too early" }).click(); await match(p, "Trading Systems Intern").getByText(`Asks for graduation ${year + 1}`).waitFor(); await search("");
    await match(p, "Sophomore Launch Program").waitFor(); const heads = await p.locator(".season h2").evaluateAll((l) => l.map((h) => h.firstChild!.textContent! + h.childNodes[1]!.textContent!)); check(heads.join() === `For Summer ${year + 1},For Summer ${year + 2}`, heads.join()); if (shots) await p.screenshot({ path: join(shots, "too-early.png") });
  });
  await step("Remind me puts one on your list for that year, and Undo takes it back", async () => {
    const m = match(p, "Trading Systems Intern"), remind = () => m.getByRole("button", { name: /^Remind me about/ }), set = m.getByRole("button", { name: /^Reminder set: / }); await remind().click(); await set.waitFor(); await p.locator(".toast").last().getByRole("button", { name: "Undo" }).click(); await remind().click(); await set.waitFor();
    await go(p, "opportunities"); await row(p, "Trading Systems Intern").getByText(`You'd fit for Summer ${year + 2}`).waitFor(); check(!(await row(p, "Trading Systems Intern").innerText()).includes(S), "kept this year's date in the name"); await go(p, "discover?view=early"); await match(p, "Sophomore Launch Program").waitFor(); check(!p.url().includes("view="), "the address kept its shortcut"); check((await match(p, "Trading Systems Intern").count()) === 0, "still offered after the reminder was set");
  });
  await step("Both last when this year's postings come down", async () => {
    items.splice(items.indexOf(kittiwake), 1); items.splice(items.indexOf(petrel), 1); await publish(); check((await tab("Too early").getAttribute("aria-pressed")) === "false", "Discover opened on Too early"); await tab("Too early").click(); await match(p, "Sophomore Launch Program").getByText("This posting has closed").waitFor({ timeout: 15_000 });
    await go(p, "opportunities"); await row(p, "Trading Systems Intern").getByText("You'd fit for").waitFor(); await go(p, "updates"); check((await p.getByText("may have closed").count()) === 0, "sent an alert about a posting that was meant to end");
  });
  await step("It fits a phone", async () => { await p.setViewportSize({ width: 375, height: 812 }); await go(p, "discover"); for (const t of ["Too early", "Everything", "Best picks"]) { await tab(t).click(); await p.locator(".match").first().waitFor(); check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${t} is wider than the phone`); } });
}

if (part === "dates") {
  items.push(job(500, "Compiler Intern", "Dunlin"), job(501, "Graphics Intern", "Plover"));
  const { p, c } = await visit(browser), old = soon(-30), task = (t: string) => p.locator(".next-row", { hasText: t }), menu = async (title: string, item: string) => { await row(p, title).getByRole("button", { name: /^More for/ }).click(); await p.getByRole("button", { name: item }).click(); };
  const file = async (click: () => Promise<unknown>) => { const [d] = await Promise.all([p.waitForEvent("download"), click()]); return { name: d.suggestedFilename(), text: readFileSync((await d.path())!, "utf8").replace(/\r\n /g, "") }; };
  const add = (within: string, name: RegExp) => p.locator(within).getByRole("button", { name }).first(), wait = async (choice: string, said: string) => { await go(p, "settings/reminders"); await p.getByLabel(/^Remind me to follow up/).selectOption({ label: choice }); await toast(p, said); await go(p, ""); };
  await p.goto(base); await ready(p); await go(p, "discover"); for (const t of ["Software Engineer Intern", "Machine Learning Intern", "Compiler Intern", "Graphics Intern", "First-Year Explorer Program"]) { await p.getByLabel("Search listings").fill(t); await match(p, t).getByRole("button", { name: /^Save / }).click(); await match(p, t).getByRole("button", { name: /^Saved: / }).waitFor(); }
  await step("An application that's been quiet for a month asks for a follow-up, and a new one doesn't", async () => {
    await go(p, "opportunities"); for (const t of ["Software Engineer Intern", "Machine Learning Intern", "Compiler Intern"]) { await menu(t, "Applied on another day…"); await p.getByLabel("Date applied").fill(old); await p.getByRole("button", { name: "Mark as applied", exact: true }).click(); await row(p, t).getByText("Follow up with ").waitFor(); }
    await row(p, "Graphics Intern").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(p, /^Marked/); await go(p, ""); await task("Follow up with Lakemont").getByText("Software Engineer Intern. No reply since you applied on ").waitFor();
    check((await p.locator(".next-row", { hasText: "Follow up with" }).count()) === 3, "not three"); check(!(await p.locator(".next-list").innerText()).includes("No date"), "a nudge says No date"); check((await task("Plover").count()) === 0, "asked about one sent today"); if (shots) await p.screenshot({ path: join(shots, "nudges-home.png") });
    await go(p, "applications"); await row(p, "Machine Learning Intern").getByText("Follow up with Northwind").waitFor();
  });
  await step("How long to wait can be changed, or turned off", async () => {
    await wait("Don't remind me", "Follow-up reminders are off"); check((await task("Follow up with").count()) === 0, "still asking after it was turned off"); await wait("After 6 weeks without a reply", "after 6 weeks"); check((await task("Follow up with").count()) === 0, "asked after a month");
    await wait("After 3 weeks without a reply", "after 3 weeks"); check((await task("Follow up with").count()) === 3, "didn't come back");
  });
  await step("I followed up takes it off Home, and Undo brings it back", async () => {
    const done = p.getByRole("button", { name: "I followed up: Software Engineer Intern" }); await done.click(); await toast(p, "Followed up"); await done.waitFor({ state: "detached" }); await p.locator(".toast", { hasText: "Followed up" }).getByRole("button", { name: "Undo" }).click(); await done.waitFor(); await done.click(); await done.waitFor({ state: "detached" });
  });
  await step("It can wait a week, or not be needed", async () => {
    await go(p, "applications"); await menu("Machine Learning Intern", "Remind me in a week"); await toast(p, "Reminder set for "); await row(p, "Machine Learning Intern").locator(".row-main").click(); await p.locator(".dates li", { hasText: "Follow up" }).waitFor(); check((await p.locator(".next-box").innerText()).includes("Follow up"), "the plan isn't next"); if (shots) await p.screenshot({ path: join(shots, "nudges-later.png") }); await p.keyboard.press("Escape"); await p.locator("aside.detail").waitFor({ state: "detached" });
    await row(p, "Compiler Intern").locator(".row-main").click(); await p.locator(".next-box").getByText("No reply since you applied on ").waitFor(); const tall = await p.locator(".edit.title").evaluate((e) => e.getBoundingClientRect().height); check(tall > 24, `the name is ${tall}px tall when the panel opens`); if (shots) await p.screenshot({ path: join(shots, "nudges-detail.png") }); await p.locator(".next-box").getByRole("button", { name: "No follow-up needed" }).click(); await toast(p, "No follow-up needed"); await p.locator(".dates .done", { hasText: "Not needed" }).waitFor(); check(!(await p.locator(".next-box").innerText()).includes("Follow up with"), "still asking");
    await go(p, ""); check((await task("Follow up with").count()) === 0, "Home still asks");
  });
  await step("A deadline goes to Apple Calendar in one tap, after asking once which calendar you use", async () => {
    const day = soon(12).replace(/-/g, ""), button = () => add(".dates", /^Add to your calendar: Deadline: First-Year Explorer Program/); await go(p, "opportunities"); await row(p, "First-Year Explorer Program").locator(".row-main").click(); await button().click(); await p.getByText("Which calendar do you use?").waitFor(); check((await p.getByText("If Google asks you to sign in").count()) === 0, "a computer keeps the date through Google's sign-in"); if (shots) await p.screenshot({ path: join(shots, "calendar-choice.png") });
    const first = await file(() => p.getByRole("button", { name: "Apple Calendar" }).click()); check(/^shortlist-calendar-[\d-]+\.ics$/.test(first.name), first.name); for (const x of ["SUMMARY:Deadline: First-Year Explorer Program\\, Quillon\r\n", `DTSTART;VALUE=DATE:${day}\r\n`, "https://example.org/jobs/3\r\n", "TRIGGER:-PT15H\r\n"]) check(first.text.includes(x), `the file has no ${x.trim()}`); check(first.text.split("BEGIN:VEVENT").length === 2, "more than one date"); await toast(p, "Open the file");
    const again = await file(() => button().click()), uid = (t: string) => /^UID:.*$/m.exec(t)![0]; check(uid(again.text) === uid(first.text), "a second copy would be added"); await go(p, ""); check(uid((await file(() => add(".agenda", /^Add to your calendar: Deadline: First-Year/).click())).text) === uid(first.text), "Home gives another id");
  });
  await step("Every date ahead can be added at once", async () => { await go(p, "calendar"); const all = await file(() => p.getByRole("button", { name: "Add every date to your calendar" }).click()); check(all.text.split("BEGIN:VEVENT").length === 3, "expected the deadline and the follow-up"); });
  await step("Google Calendar opens with the date filled in, and explains how to add them all", async () => {
    await go(p, "settings/reminders"); await p.getByLabel(/^Calendar/).selectOption({ label: "Google Calendar" }); if (shots) await p.screenshot({ path: join(shots, "calendar-settings.png") }); await go(p, "calendar"); await p.getByRole("button", { name: "Agenda" }).click(); if (shots) await p.screenshot({ path: join(shots, "calendar-agenda.png") });
    const [asked, page] = await Promise.all([c.waitForEvent("request", (r) => r.url().startsWith("https://calendar.google.com/")), c.waitForEvent("page"), add(".agenda-days", /^Add to your calendar: Deadline: First-Year/).click()]), q = new URL(asked.url()).searchParams; check(q.get("text") === "Deadline: First-Year Explorer Program, Quillon" && q.get("dates")!.startsWith(soon(12).replace(/-/g, "")) && q.get("details") === "https://example.org/jobs/3", asked.url()); check(!asked.headers().referer, "it told Google which page you were on"); await page.close();
    await p.getByRole("button", { name: "Add every date to your calendar" }).click(); await p.getByRole("dialog").getByText("Import & export").waitFor(); if (shots) await p.screenshot({ path: join(shots, "calendar-google-all.png") }); check((await file(() => p.getByRole("button", { name: "Download the file" }).click())).text.split("BEGIN:VEVENT").length === 3, "the file is missing a date"); await p.keyboard.press("Escape");
  });
  await step("A date that has passed or isn't known to the day has no button", async () => {
    await go(p, "opportunities"); await row(p, "First-Year Explorer Program").locator(".row-main").click(); await p.getByRole("button", { name: "Add a date" }).click(); await p.getByLabel("Type of date").selectOption({ label: "Interview" }); const dates = p.locator("section.block", { hasText: /^Dates/ }); await dates.getByLabel("Date", { exact: true }).fill(soon(-3)); await dates.getByRole("button", { name: "Add", exact: true }).click(); await p.locator(".dates li", { hasText: "Interview" }).waitFor(); check((await p.locator(".dates li", { hasText: "Interview" }).getByRole("button", { name: /^Add to your calendar/ }).count()) === 0, "offered a date that has passed");
  });
  await step("An interview shows its time everywhere, and goes to the calendar at that time where you are", async () => {
    const zone = await p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), dates = p.locator("section.block", { hasText: /^Dates/ }); await go(p, "opportunities"); await row(p, "Graphics Intern").locator(".row-main").click(); await p.getByRole("button", { name: "Add a date" }).click(); await p.getByLabel("Type of date").selectOption({ label: "Interview" }); await dates.getByLabel("Date", { exact: true }).fill(soon(5)); await dates.getByLabel("Time, optional", { exact: true }).fill("14:30"); await dates.getByRole("button", { name: "Add", exact: true }).click(); await p.locator(".dates li", { hasText: "2:30 pm" }).waitFor();
    await go(p, ""); await p.locator(".agenda li", { hasText: "2:30 pm" }).getByText("Interview").waitFor(); await go(p, "calendar"); await p.getByRole("button", { name: "Agenda" }).click(); const line = p.locator(".agenda-days li", { hasText: "Graphics Intern" }); check((await line.innerText()).includes("2:30 pm"), `the agenda says only ${(await line.innerText()).replace(/\n/g, ", ")}`);
    await go(p, "settings/reminders"); await p.getByLabel(/^Calendar/).selectOption({ label: "Apple Calendar" }); await go(p, "calendar"); await p.getByRole("button", { name: "Agenda" }).click(); const { text } = await file(() => line.getByRole("button", { name: /^Add to your calendar: Interview/ }).click()); check(text.includes(`DTSTART;TZID=${zone}:${soon(5).replace(/-/g, "")}T143000\r\n`) && text.includes(`BEGIN:VTIMEZONE\r\nTZID:${zone}\r\n`), `the time is ${/^DTSTART.*$/m.exec(text)?.[0]}`);
  });
  await step("An empty date or time field says what goes in it, because an iPhone shows nothing there", async () => {
    await go(p, "opportunities"); await row(p, "Graphics Intern").locator(".row-main").click(); const says = (label: string, part = "section.block") => p.locator(part).getByLabel(label, { exact: true }).first(), hint = (label: string) => says(label).getAttribute("data-empty");
    const due = says("Due, optional"); check((await hint("Due, optional")) === "Due, optional", "the task's date is a blank box"); await p.getByLabel("Task", { exact: true }).fill("Ask Sam about the team"); await due.fill(soon(3)); check((await hint("Due, optional")) === null, "the hint covers the date you picked"); await p.locator("section.block", { hasText: /^Tasks/ }).getByRole("button", { name: "Add", exact: true }).click(); await p.locator(".tasks li", { hasText: "Ask Sam" }).waitFor();
    await p.getByRole("button", { name: "Add a task" }).click(); check((await hint("Due, optional")) === "Due, optional", "blank again after adding one"); await p.getByRole("button", { name: "Add a date" }).click(); check((await hint("Date")) === "Date" && (await hint("Time, optional")) === "Time, optional", "the date and time are blank boxes"); await p.keyboard.press("Escape");
    const blank = async (where: string) => { const all = p.locator("input[type=date],input[type=time]"); await all.first().waitFor(); const bad = await all.evaluateAll((l) => (l as HTMLInputElement[]).filter((x) => !x.value && !x.dataset.empty).length); check(!bad, `${bad} blank with no hint ${where}`); };
    await go(p, "opportunities"); await p.keyboard.press("n"); await p.keyboard.type("Copy Editing Intern at Fable & Quill"); await p.getByLabel("Already applied").check(); await blank("in the Add window");
    const day = p.getByLabel("Date applied, optional"); await day.fill(soon(-3)); await p.getByLabel("Already applied").uncheck(); await p.getByLabel("Already applied").check(); check((await day.inputValue()) === soon(-3) && (await day.getAttribute("data-empty")) === null, "the hint covers the day you picked"); await day.fill(""); await blank("after clearing it"); await p.getByRole("button", { name: "Save and open" }).click(); await p.locator("aside.detail").getByText("Date not known").waitFor(); await blank("where you applied on a day you don't remember"); await p.keyboard.press("Escape");
    await row(p, "Machine Learning Intern").locator(".row-main").click(); await p.locator("aside.detail").getByRole("button", { name: /^Snooze/ }).click(); await p.getByText("Pick a date").waitFor(); await blank("in the snooze menu"); await p.keyboard.press("Escape");
    await go(p, "import"); await p.locator("input[type=file]").nth(1).setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Company,Deadline\nGeometry Summer School,Ostrava Institute,sometime in March\n") }); await p.getByRole("button", { name: "Preview import" }).click(); await p.getByText("sometime in March").waitFor(); await blank("in an import");
  });
  await step("Home knows a deadline that comes after another date, and never makes up a day for one known only by its month", async () => {
    const at = new Date(Date.now() + 70 * 864e5), long = at.toLocaleString("en-US", { month: "long", year: "numeric" }), short = at.toLocaleString("en-US", { month: "short", year: "numeric" }), home = (t: string) => p.locator(".match", { hasText: t });
    await go(p, "import"); await p.locator("input[type=file]").nth(1).setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from(`Name,Company,Deadline,Link\nAnalysis Summer Program,Hartwell,${long},https://example.org/analysis\nTopology Summer Program,Lakemont,${soon(16)},https://example.org/topology\n`) }); await p.getByRole("button", { name: "Preview import" }).click(); await p.getByRole("button", { name: /^Import 2/ }).click(); await p.getByRole("heading", { name: "Import finished" }).waitFor();
    await go(p, "opportunities"); await row(p, "Topology Summer Program").locator(".row-main").click(); await p.getByRole("button", { name: "Add a date" }).click(); await p.getByLabel("Type of date").selectOption("recommendation"); await p.getByLabel("Date", { exact: true }).fill(soon(6)); await p.locator("section.block", { hasText: /^Dates/ }).getByRole("button", { name: "Add", exact: true }).click(); await p.locator(".dates li", { hasText: "Recommendation due" }).waitFor(); await p.keyboard.press("Escape");
    await go(p, ""); await home("Analysis Summer Program").getByText(`Deadline ${short}.`).waitFor(); await home("Analysis Summer Program").getByText("Only the month of the deadline is known").waitFor(); await home("Topology Summer Program").getByText(/ Deadline [A-Z][a-z]+ \d+/).waitFor(); check(!(await home("Topology Summer Program").innerText()).includes("No deadline recorded"), "Home says there's no deadline"); return short;
  });
  await step("On an iPhone, one tap is enough, a message never covers the tabs, and Google's sign-in is explained", async () => {
    const { c: phone, p: q } = await visit(browser, { viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1" }, true);
    if (!safari) await (await phone.newCDPSession(q)).send("Emulation.setSafeAreaInsetsOverride" as any, { insets: { bottom: 34 } }); // the bar at the bottom of the screen, which only Chrome can imitate
    await q.goto(base); await ready(q); await go(q, "discover"); await match(q, "First-Year Explorer Program").getByRole("button", { name: /^Save / }).click(); await toast(q, "Saved"); await q.waitForTimeout(250);
    const [message, tabs] = await Promise.all([q.locator(".toast").last().boundingBox(), q.locator(".sidebar").boundingBox()]); check(message!.y + message!.height <= tabs!.y, `it covers ${Math.round(message!.y + message!.height - tabs!.y)}px of the tabs`);
    // An iPhone spends the first tap on a hover style if it reveals anything, and only the second tap counts.
    await go(q, "opportunities"); const line = row(q, "First-Year Explorer Program"), pick = () => line.locator(".pick input").evaluate((e) => getComputedStyle(e).opacity); const touch = await q.evaluate(() => !matchMedia("(hover: hover)").matches); // Safari's engine may keep the Mac's mouse even when it's told to be a phone
    check((await pick()) === "0", "the box shows before you touch it"); if (touch) { await line.locator(".row-main").hover(); await q.waitForTimeout(200); check((await pick()) === "0", "the first tap on a row only shows its box"); } else check(safari, "this browser didn't act like a phone");
    const reveals = await q.evaluate(() => { const out: string[] = [], walk = (rules: CSSRuleList) => { for (const r of rules) { if (r instanceof CSSMediaRule && (/hover: ?hover/.test(r.media.mediaText) || !matchMedia(r.media.mediaText).matches)) continue; if (r instanceof CSSStyleRule && /:hover/.test(r.selectorText) && ["opacity", "visibility", "display", "width", "height"].some((k) => r.style.getPropertyValue(k))) out.push(r.selectorText); if ("cssRules" in r) walk(r.cssRules as CSSRuleList); } }; for (const s of document.styleSheets) walk(s.cssRules); return out; }); check(!reveals.length, `these use up the first tap: ${reveals.join(" | ")}`);
    await line.locator(".row-main").tap(); await q.locator(".dates").getByRole("button", { name: /^Add to your calendar/ }).tap(); await q.getByText("If Google asks you to sign in").waitFor({ timeout: 3000 }); if (shots) await q.screenshot({ path: join(shots, "calendar-choice-phone.png") }); await phone.close();
  });
  await step("It fits a phone, in black and in white", async () => {
    await p.setViewportSize({ width: 375, height: 812 }); await wait("After 2 weeks without a reply", "after 2 weeks"); await go(p, "applications"); await row(p, "Compiler Intern").locator(".row-main").click(); await p.locator(".dates .done", { hasText: "Not needed" }).getByRole("checkbox").click(); await p.locator(".next-box").getByText("Follow up").first().waitFor();
    for (const colorScheme of ["light", "dark"] as const) { await p.emulateMedia({ colorScheme }); for (const [name, path] of [["home", ""], ["calendar", "calendar"], ["reminders", "settings/reminders"], ["detail", "applications"]] as const) {
      await go(p, path); if (name === "detail") { await row(p, "Machine Learning Intern").locator(".row-main").click(); await p.locator(".dates .to-calendar").waitFor(); } if (name === "calendar") { const off = await p.locator(".to-calendar").first().evaluate((e) => { const mid = (x: Element) => { const r = x.getBoundingClientRect(); return r.x + r.width / 2; }; return Math.abs(mid(e) - mid(e.firstElementChild!)); }); check(off < 1, `the calendar icon is ${off}px off center`); } if (name === "home") { const ring = await p.locator(".done-btn").first().boundingBox(); check(ring!.width < 30, `the circle is ${ring!.width}px wide`); } await p.waitForTimeout(150); const wide = await p.evaluate(() => Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll(".agenda li, .dates li, .toolbar, .next-box")].map((e) => e.getBoundingClientRect().right)) - innerWidth); check(wide <= 0, `${name} is ${wide}px too wide`); if (shots) await p.screenshot({ path: join(shots, `dates-375-${colorScheme}-${name}.png`) });
    } }
  });
}

if (part === "discover") {
  // Enough listings to press "Show more" twice, plus the kinds of posting that used to slip through.
  items.push(...Array.from({ length: 60 }, (_, i) => job(200 + i, `Backend Intern ${String(i).padStart(2, "0")}`, `Harbor ${i}`)), job(300, "Robotics Software Intern", "Kestrel", { degrees: ["Bachelor's", "Master's"], description: "You will build tools with Python.\nCurrently pursuing a Master's degree or PhD in Computer Science." }), job(301, "Data Platform Intern", "Osprey", { description: "You will build tools with Python. Must be graduating in 2027 or 2028." }), job(302, "Search Intern", "Heron", { description: "" }));
  const { p } = await visit(browser), titles = () => p.locator(".match-title").allInnerTexts(), more = () => p.getByRole("button", { name: /^Show \d+ more/ }), rows = (n: number) => p.waitForFunction((k) => document.querySelectorAll(".match").length === k, n), top = (t: string) => match(p, t).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  await p.goto(base); await ready(p); await go(p, "settings/profile"); await p.getByLabel("Class year").selectOption("first-year"); await p.getByRole("button", { name: "Save profile" }).click(); await toast(p, "Profile saved");
  await step("Roles for graduate students or other years aren't suggested to a first-year", async () => {
    await go(p, "discover"); await more().click(); await rows(40); await more().click(); await rows(60); while (await more().count()) { const n = await p.locator(".match").count(); await more().click(); await p.waitForFunction((k) => document.querySelectorAll(".match").length > k, n); }
    const all = await titles(); for (const t of ["Robotics Software Intern", "Data Platform Intern", "Research Scientist Intern, PhD"]) check(!all.includes(t), `${t} is a best pick`); await match(p, "Search Intern").getByText("The posting couldn't be read").waitFor(); return `${all.length} picks`;
  });
  await step("Show more stays open and rows stay put while you save and apply", async () => {
    await p.reload(); await go(p, "discover"); await more().click(); await rows(40); await more().click(); await rows(60); const before = await titles(), [save, applied, started, gone] = [before[25]!, before[47]!, before[50]!, before[52]!];
    await match(p, save).scrollIntoViewIfNeeded(); let y = await top(save); await match(p, save).getByRole("button", { name: /^Save / }).click(); await match(p, save).getByRole("button", { name: /^Saved: / }).waitFor(); check((await titles()).join() === before.join(), "saving changed the list"); check(Math.abs((await top(save)) - y) < 2, "the page jumped after saving");
    await match(p, applied).scrollIntoViewIfNeeded(); y = await top(applied); await match(p, applied).getByRole("button", { name: /^Mark .* as applied$/ }).click(); await match(p, applied).getByRole("button", { name: /^Applied: / }).waitFor(); check((await titles()).join() === before.join(), "applying changed the list"); check(Math.abs((await top(applied)) - y) < 2, "the page jumped after applying");
    await match(p, started).getByRole("button", { name: /^More for/ }).click(); await p.getByRole("menuitem", { name: "I've started it" }).or(p.getByRole("button", { name: "I've started it" })).first().click(); await match(p, started).getByRole("button", { name: /^Started: / }).waitFor();
    await match(p, gone).getByRole("button", { name: /^Not for me/ }).click(); await match(p, gone).waitFor({ state: "detached" }); const after = await titles(), left = before.filter((t) => t !== gone); check(after.slice(0, left.length).join() === left.join(), "removing one changed more than that row");
    if (shots) for (const [i, t] of [save, applied].entries()) await match(p, t).evaluate((e) => e.scrollIntoView({ block: "center" })).then(() => p.screenshot({ path: join(shots, `marks-${i}.png`) }));
  });
  await step("Applied is green and Saved is yellow, in light and dark", async () => {
    const tint = (name: RegExp) => p.getByRole("button", { name }).first().evaluate((e) => { const x = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!; x.fillStyle = getComputedStyle(e).backgroundColor; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); });
    for (const colorScheme of ["light", "dark"] as const) { await p.emulateMedia({ colorScheme }); const [gr, gg, gb] = await tint(/^Applied: /), [yr, yg, yb] = await tint(/^Saved: /); check(gg! > gr! + 8 && gg! > gb! + 4, `${colorScheme}: applied is ${[gr, gg, gb]}`); check(yr! > yb! + 20 && yg! > yb! + 15, `${colorScheme}: saved is ${[yr, yg, yb]}`); }
    await p.emulateMedia({ colorScheme: "light" });
  });
  await step("A saved row can be marked applied, its box opens it, and Undo clears the mark", async () => {
    const row = p.locator(".match.marked").first(), t = await row.locator(".match-title").innerText(); await row.getByRole("button", { name: /^Mark .* as applied$/ }).click(); await match(p, t).getByRole("button", { name: /^Applied: / }).waitFor();
    await p.locator(".toast", { hasText: /^Marked/ }).last().getByRole("button", { name: "Undo" }).click(); await match(p, t).getByRole("button", { name: /^Saved: / }).click(); await p.locator("aside.detail").getByText(t).first().waitFor(); check((await p.locator(".match").count()) >= 59, "opening one closed the list behind it"); await p.keyboard.press("Escape"); await p.locator("aside.detail").waitFor({ state: "detached" });
  });
  await step("They're gone from Discover the next time you come, and on your list", async () => {
    const marked = await p.locator(".match.marked .match-title").allInnerTexts(); check(marked.length === 3, `${marked.length} marked rows`); await p.getByRole("link", { name: "Applications" }).click(); await p.locator(".row").first().waitFor(); await p.getByRole("link", { name: "Discover" }).click(); await p.locator(".match").first().waitFor(); check((await p.locator(".match.marked").count()) === 0, "still marked in Discover");
    for (const t of marked) { await p.getByLabel("Search listings").fill(t); await p.locator(".mine", { hasText: t }).waitFor(); await p.getByText("No other listings match").waitFor(); await p.getByLabel("Search listings").fill(""); await p.locator(".match").first().waitFor(); }
    await go(p, "opportunities"); for (const t of marked) { await p.getByLabel("Search opportunities").fill(t); await row(p, t).waitFor(); }
  });
}

if (part === "alone") {
  const { p, c } = await visit(browser);
  await step("A first visit shows today's listings with no account or setup", async () => { const t = performance.now(); await p.goto(base); await ready(p); await match(p, "First-Year Explorer Program").waitFor(); return `${Math.round(performance.now() - t)} ms`; });
  await step("Your class year changes what fits", async () => { await go(p, "settings/profile"); await p.getByLabel("Class year").selectOption("first-year"); await p.getByRole("button", { name: "Save profile" }).click(); await toast(p, "Profile saved"); await go(p, "discover"); await match(p, "First-Year Explorer Program").getByText("Eligibility and timing confirmed").waitFor(); check((await p.locator(".match", { hasText: "PhD" }).count()) === 0, "a PhD role is among the best picks"); });
  await step("Applied, Save, and Delete work and are still there after a reload", async () => {
    await match(p, "Software Engineer Intern").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(p, /^Marked/); await match(p, "Machine Learning Intern").getByRole("button", { name: /^Save / }).click(); await toast(p, "Saved to your list");
    const gone = await match(p, "Platform Intern 1").locator(".match-title").innerText(); await match(p, "Platform Intern 1").getByRole("button", { name: /^Not for me/ }).click(); await toast(p, "Removed"); await p.reload(); await go(p, "applications"); await row(p, "Software Engineer Intern").waitFor(); await go(p, "opportunities"); await row(p, "Machine Learning Intern").waitFor(); await go(p, "discover"); const titles = async () => { await match(p, "Platform Intern").waitFor(); return p.locator(".match-title").allInnerTexts(); };
    await p.getByLabel("Search listings").fill("Platform Intern 1"); await p.locator(".match", { hasText: "First-Year Explorer Program" }).waitFor({ state: "detached" }); // search covers every listing, not just the best picks
    const found = await titles(); check(found.length >= 10 && !found.includes(gone), `searching for ${gone} found ${found.length}, and it came back`); await p.getByLabel("Search listings").fill("");
  });
  await step("Undo, Deleted, and Restore work", async () => { await go(p, "opportunities"); await row(p, "Machine Learning Intern").getByRole("button", { name: /^Delete / }).click(); await toast(p, /^Deleted/); await p.locator(".toast").first().getByRole("button", { name: "Undo" }).click(); await row(p, "Machine Learning Intern").waitFor(); await row(p, "Machine Learning Intern").getByRole("button", { name: /^Delete / }).click(); await go(p, "deleted"); await row(p, "Machine Learning Intern").getByRole("button", { name: "Restore" }).click(); await toast(p, "Back on your list"); });
  await step("Addresses can be reloaded and shared, and Back works", async () => { await go(p, "opportunities"); await row(p, "Machine Learning Intern").locator(".row-main").click(); await p.locator("aside.detail").waitFor(); check(p.url().startsWith(`${base}opportunities?open=`), `the address is ${p.url()}`); await p.reload(); await p.locator("aside.detail").getByText("Machine Learning Intern").first().waitFor(); await p.keyboard.press("Escape"); await p.getByRole("link", { name: "Calendar" }).click(); check(p.url() === `${base}calendar`, "links lost the folder"); await p.goBack(); check(p.url().startsWith(`${base}opportunities`), "Back went elsewhere"); });
  await step("A link that can't be read is still saved, and says why", async () => { await p.keyboard.press("n"); await p.keyboard.type("https://careers.example.net/jobs/quantum-intern"); await p.keyboard.press("Enter"); await toast(p, "Saved"); await p.getByLabel("Search opportunities").fill("quantum"); await row(p, "quantum").locator(".row-main").click(); await p.locator("aside.detail").getByText("can't be read from the browser").waitFor(); await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Clear", exact: true }).click(); await row(p, "Machine Learning Intern").waitFor(); });
  await step("Everything can be exported and brought into another browser, twice, with no copies", async () => {
    await go(p, "settings/data"); const [d] = await Promise.all([p.waitForEvent("download"), p.getByRole("link", { name: "Everything (JSON)" }).click()]), file = join(dir, "shortlist-everything.json"); await d.saveAs(file); check(JSON.parse(readFileSync(file, "utf8")).opportunities.length === 3, "the export doesn't hold three items");
    const other = await visit(browser, {}, true), q = other.p; await go(q, "opportunities"); await q.waitForTimeout(300); check(!(await q.locator(".row").count()), "the second browser didn't start empty"); await go(q, "import"); await q.locator("input[type=file]").first().setInputFiles(file); await toast(q, "Added 3 items"); await row(q, "Machine Learning Intern").waitFor(); await go(q, "import"); await q.locator("input[type=file]").first().setInputFiles(file); await toast(q, "already here"); await go(q, "settings/profile"); check((await q.getByLabel("Class year").inputValue()) === "first-year", "settings didn't come along"); await other.c.close();
  });
  await step("A spreadsheet can be imported", async () => { await go(p, "import"); await p.locator("input[type=file]").nth(1).setInputFiles({ name: "tracker.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Company,Status\nWidget Intern,Tidewater,Applied\n") }); await p.getByRole("button", { name: "Preview import" }).click(); await p.getByRole("button", { name: /^Import 1/ }).click(); await p.getByText("Import finished").waitFor(); });
  await step("Update now fetches what GitHub published since the page was opened, and says so only when there's something new", async () => {
    await go(p, "settings/sources"); const update = p.getByRole("button", { name: "Update now" }); await update.click(); await toast(p, /^You have the latest, from /);
    items.push(job(90, "Brand New Intern", "Tidewater")); builtAt = new Date().toISOString(); await update.click(); await toast(p, "New listings are in"); await update.click(); await toast(p, /^You have the latest, from /); await go(p, "discover"); await p.getByLabel("Search listings").fill("Brand New"); await match(p, "Brand New Intern").waitFor(); });
  await step("With the connection gone, your list still opens and changes still save", async () => { await go(p, "opportunities"); await c.setOffline(true); try { await row(p, "Machine Learning Intern").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(p, /^Marked/); await p.getByRole("link", { name: "Applications" }).click(); await row(p, "Machine Learning Intern").waitFor(); } finally { await c.setOffline(false); } });
  await step("Deleting everything empties this browser", async () => { await go(p, "settings/data"); await p.getByRole("button", { name: "Delete everything here" }).click(); await p.getByRole("dialog").getByRole("button", { name: "Delete everything" }).click(); await toast(p, "deleted"); await go(p, "opportunities"); await p.waitForTimeout(500); check((await p.locator(".row").count()) === 0, "something is left"); });
}
if (part === "sync") {
  const a = await visit(browser), b = await visit(browser, { viewport: { width: 375, height: 812 }, hasTouch: true }, true);
  await step("A public repository is refused before anything is sent", async () => { await a.p.goto(base); await ready(a.p); hub.private = false; await go(a.p, "settings/sync"); await a.p.getByLabel("Repository").fill("me/shortlist-data"); await a.p.getByLabel("Key").fill(KEY); await a.p.getByRole("button", { name: "Connect" }).click(); await toast(a.p, "is public"); check(!hub.file, "a file was saved to a public repository"); hub.private = true; });
  await step("Connecting a laptop, then a phone, gives both the same list", async () => { await go(a.p, "discover"); await match(a.p, "Software Engineer Intern").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(a.p, /^Marked/); await link(a.p); check(hub.file, "nothing was saved"); await b.p.goto(at(b.p)); await ready(b.p); await link(b.p); await go(b.p, "applications"); await row(b.p, "Software Engineer Intern").waitFor(); });
  await step("A change on the phone reaches the laptop by itself", async () => { await go(b.p, "discover"); await match(b.p, "Machine Learning Intern").getByRole("button", { name: /^Save / }).click(); await toast(b.p, "Saved"); const n = hub.n; for (let i = 0; i < 40 && hub.n === n; i++) await b.p.waitForTimeout(250); check(hub.n > n, "the phone never sent its change"); await go(a.p, "opportunities"); await row(a.p, "Machine Learning Intern").waitFor({ timeout: 12_000 }); });
  await step("Edits made on both at once are combined", async () => { await go(b.p, "discover"); await Promise.all([(async () => { await go(a.p, "discover"); await match(a.p, "Platform Intern 2").getByRole("button", { name: /^Save / }).click(); })(), match(b.p, "Platform Intern 3").getByRole("button", { name: /^Save / }).click()]); await toast(a.p, "Saved"); for (const x of [a, b, a]) { await go(x.p, "settings/sync"); await x.p.getByRole("button", { name: "Sync now" }).click(); await toast(x.p, "Synced"); } for (const x of [a, b]) { await go(x.p, "opportunities"); await row(x.p, "Platform Intern 2").waitFor(); await row(x.p, "Platform Intern 3").waitFor(); } });
  await step("An expired key says so on every page, and work carries on", async () => { hub.working = false; await go(a.p, "settings/sync"); await a.p.getByRole("button", { name: "Sync now" }).click(); await toast(a.p, "doesn't accept this key"); await go(a.p, "opportunities"); await a.p.locator(".notice", { hasText: "doesn't accept this key" }).waitFor(); await row(a.p, "Platform Intern 2").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(a.p, /^Marked/); });
  await step("The key is never in the saved file", async () => { check(!hub.file!.text.includes(KEY), "the key was saved"); check([...hub.seen].every((x) => x.startsWith("/repos/me/shortlist-data")), `other addresses were used: ${[...hub.seen]}`); });
}
if (part === "tabs") {
  await step("A connection that drops while the app is loading is tried again, and a dead one is explained", async () => {
    const { c, p } = await visit(browser, {}, true); let drops = 1; await c.route("**/*.wasm", (r) => (drops-- > 0 ? r.abort() : r.fallback())); await p.goto(at(p)); await ready(p); check(drops < 0, "nothing was dropped");
    drops = 99; await p.goto(at(p) + "discover"); await p.getByText("couldn't finish loading").waitFor(); await c.close(); open.length = 0;
  });
  const { c, p } = await visit(browser);
  await step("Two tabs share one list, and each sees the other's changes", async () => { await p.goto(base); await ready(p); const q = await tab(c); await q.goto(`${base}opportunities`); await p.getByRole("link", { name: "Discover" }).click(); await match(p, "Software Engineer Intern").getByRole("button", { name: /^Save / }).click(); await toast(p, "Saved"); await row(q, "Software Engineer Intern").waitFor(); await row(q, "Software Engineer Intern").getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(q, /^Marked/); await p.getByRole("link", { name: "Applications" }).click(); await row(p, "Software Engineer Intern").waitFor(); });
  await step("Closing the first tab leaves the second one working", async () => { const q = open[1]!; await p.close(); await q.getByRole("link", { name: "Discover" }).click(); await match(q, "Machine Learning Intern").waitFor({ timeout: 15_000 }); await match(q, "Machine Learning Intern").getByRole("button", { name: /^Save / }).click(); await toast(q, "Saved"); await q.reload(); await q.getByRole("link", { name: "Opportunities" }).click(); await row(q, "Machine Learning Intern").waitFor(); });
  await step("An import made in the second tab works", async () => { const q = open[1]!, r = await tab(c); await r.goto(`${base}import`); await r.locator("input[type=file]").nth(1).setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Company\nSecond Tab Intern,Tidewater\n") }); await r.getByRole("button", { name: "Preview import" }).click(); await r.getByRole("button", { name: /^Import 1/ }).click(); await r.getByText("Import finished").waitFor(); await q.getByRole("button", { name: /^Probably skip/ }).click(); await row(q, "Second Tab Intern").waitFor(); });
  await step("An update cut off by leaving the page starts over the next time", async () => {
    const { c, p } = await visit(browser, {}, true); let asked = 0, answers = true; await c.route("https://boards-api.greenhouse.io/**", (r) => { asked++; if (answers) return r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { jobs: [] } }); });
    await go(p, "settings/sources"); await p.getByLabel("Company job link").fill("https://boards.greenhouse.io/tidewater/jobs/1"); await p.getByRole("button", { name: "Add company" }).click(); await toast(p, "Added");
    items.push(job(91, "Night Ferry Intern", "Tidewater")); builtAt = new Date().toISOString(); answers = false; const before = asked; await go(p, "discover"); for (let i = 0; asked === before && i < 200; i++) await p.waitForTimeout(50); check(asked > before, "the update never started");
    answers = true; await go(p, "discover"); await p.getByLabel("Search listings").fill("Night Ferry"); await match(p, "Night Ferry Intern").waitFor({ timeout: 15_000 });
  });
  await step("A first visit cut off while it was making its files still opens the next time", async () => {
    const { c, p } = await visit(browser); bases.set(c, base.replace("localhost", "127.0.0.1")); await p.goto(at(p) + "app.webmanifest"); // an address of its own, with nothing stored yet
    await p.evaluate(async () => { const make = { create: true }, d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("shortlist", make)).getDirectoryHandle(".opaque", make); await d.getFileHandle("the-only-one", make); });
    await p.goto(at(p)); await ready(p); await go(p, "discover"); await match(p, "Machine Learning Intern").getByRole("button", { name: /^Save / }).click(); await toast(p, "Saved"); await p.reload(); await go(p, "opportunities"); await row(p, "Machine Learning Intern").waitFor(); await c.close(); open.pop();
  });
  await step("If a tab from before an update is still open, a new button says so, and closing that tab is enough", async () => {
    const { c, p } = await visit(browser, {}, true), n = open.length; await p.route("**/worker-*.js", async (r) => { const response = await r.fetch(), body = await response.text(); check(body.includes("calendar.ics"), "the old version couldn't be made"); await r.fulfill({ response, body: body.replaceAll("calendar.ics", "calendar.new") }); }); // it has never heard of calendar files
    await p.goto(at(p)); await ready(p); await go(p, "discover"); await match(p, "First-Year Explorer Program").getByRole("button", { name: /^Save / }).click(); await toast(p, "Saved");
    const q = await tab(c), press = () => q.getByRole("button", { name: /^Add to your calendar: Deadline: First-Year Explorer Program/ }).first().click(); await go(q, "calendar"); await q.getByRole("button", { name: "Agenda" }).click(); await press(); await q.getByRole("button", { name: /^Apple Calendar/ }).click(); await toast(q, "An older version of Shortlist is still open in another tab. Close that tab, then try again.");
    await p.close(); const [d] = await Promise.all([q.waitForEvent("download"), press()]); check(d.suggestedFilename().endsWith(".ics"), `it saved ${d.suggestedFilename()}`); await c.close(); open.length = n - 1;
  });
  await step("A page kept in the background lets go of the list, and picks it up again if you come back", async () => {
    // Safari does this whenever you leave a page. Its test engine never does, so this sends the page the same two events.
    const p = open.at(-1)!, event = (name: string) => p.evaluate((n) => void dispatchEvent(new PageTransitionEvent(n, { persisted: true })), name), held = async (n: number) => { let k = -1; for (let i = 0; i < 100; i++) { k = await p.evaluate(async () => (await navigator.locks.query()).held!.length); if (k === n) return; await p.waitForTimeout(50); } throw new Error(`${k} pages hold the list, not ${n}`); };
    await go(p, "discover"); await held(1); await event("pagehide"); await held(0); await event("pageshow"); await held(1); await match(p, "Machine Learning Intern").getByRole("button", { name: /^Save / }).click(); await match(p, "Machine Learning Intern").getByRole("button", { name: /^Saved: / }).waitFor();
  });
}
if (part === "look") {
  await step("Every page fits a phone and a laptop, in black and in white", async () => {
    let n = 0;
    for (const [w, h] of [[375, 812], [1280, 820]] as const) for (const colorScheme of ["light", "dark"] as const) {
      const { p, c } = await visit(browser, { viewport: { width: w, height: h }, colorScheme }); await p.goto(base); await ready(p);
      for (const path of ["", "discover", "import", "settings/sync", "settings/sources", "settings/data", "apply"]) {
        await go(p, path); await p.waitForTimeout(120); const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); check(wide <= 0, `${path || "home"} is ${wide}px too wide at ${w}`);
        const nameless = await p.evaluate(() => [...document.querySelectorAll("button,a[href],input,select")].filter((e) => (e as HTMLElement).offsetParent && !(e.getAttribute("aria-label") || e.textContent?.trim() || (e as HTMLInputElement).labels?.length || e.getAttribute("title"))).map((e) => e.outerHTML.slice(0, 90))); check(!nameless.length, `${path}: no name on ${nameless[0]}`);
        if (shots) await p.screenshot({ path: join(shots, `${w}-${colorScheme}-${path.replace("/", "-") || "home"}.png`) }); n++;
      }
      await c.close(); open.length = 0;
    }
    return `${n} screens`;
  });
  await step("Nothing is requested from anywhere but this site", async () => { const { p, c } = await visit(browser), away: string[] = []; c.on("request", (r) => !r.url().startsWith(base) && !/^(blob|data):/.test(r.url()) && away.push(r.url())); await p.goto(base); await ready(p); await go(p, "discover"); await p.waitForTimeout(500); check(!away.length, `it asked for ${away[0]}`); });
}
await step(`No errors in the browser console, ${part}`, async () => check(!problems.length, problems.slice(0, 3).join(" | ")));
await browser.close(); for (const x of servers) x.close(); rmSync(dir, { recursive: true, force: true });
console.log(`\n${ok} of ${ok + bad} ${part} checks passed`);
process.exit(bad ? 1 : 0);
