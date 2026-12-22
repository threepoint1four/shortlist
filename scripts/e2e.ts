// Drives the real app in Chrome against a throwaway demo database: npm run test:e2e
// The list, the other pages, and the look of every page run side by side, each with its own server and database. Set SHOTS=folder to keep screenshots. Nothing here reads or writes your real data.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const part = process.env.E2E_PART, port = { audit: "4188", pages: "4189" }[part ?? ""] ?? "4187", base = `http://localhost:${port}`, shots = process.env.SHOTS;
if (!part) {
  const began = performance.now(), run = (E2E_PART: string) => new Promise<number>((ok) => spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, E2E_PART }, stdio: "inherit" }).on("exit", (code) => ok(code ?? 1)));
  const codes = await Promise.all([run("list"), run("pages"), run("audit")]);
  console.log(`${codes.every((c) => !c) ? "All browser tests passed" : "Some browser tests failed"} in ${((performance.now() - began) / 1000).toFixed(1)} s`);
  process.exit(Math.max(...codes));
}
const dir = mkdtempSync(join(tmpdir(), "shortlist-e2e-"));
if (shots) mkdirSync(shots, { recursive: true });
const password = /DEMO_PASSWORD = "([^"]+)"/.exec(readFileSync(new URL("./demo.ts", import.meta.url), "utf8"))![1]!;
const server = spawn(process.execPath, ["scripts/demo.ts"], { env: { ...process.env, DEMO_DIR: dir, PORT: port }, stdio: ["ignore", "pipe", "inherit"] });
const results: { name: string; ok: boolean; note: string; ms: number }[] = [];
async function step(name: string, work: () => Promise<string | void>) {
  const t = performance.now();
  try { const note = await work(); results.push({ name, ok: true, note: note ?? "", ms: performance.now() - t }); console.log(`pass  ${name}${note ? ` (${note})` : ""}`); }
  catch (e) { results.push({ name, ok: false, note: (e as Error).message.split("\n").slice(0, 6).join(" | "), ms: performance.now() - t }); console.log(`FAIL  ${name}\n      ${(e as Error).message.split("\n").slice(0, 12).join("\n      ")}`); if (shots) await page?.screenshot({ path: join(shots, `fail-${results.length}.png`) }).catch(() => {}); await page?.keyboard.press("Escape").catch(() => {}); }
}
function check(ok: unknown, why: string): asserts ok { if (!ok) throw new Error(why); }
let page: Page | undefined;

async function main() {
  await new Promise<void>((ok, no) => { server.stdout.on("data", (d) => String(d).includes("is running") && ok()); server.on("exit", () => no(new Error("The demo server didn't start"))); setTimeout(() => no(new Error("The demo server took too long")), 30_000).unref(); });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: "light", reducedMotion: "reduce" });
  const p = (page = await desktop.newPage()); p.setDefaultTimeout(6000);
  const problems: string[] = [];
  const listen = (x: Page) => { x.on("pageerror", (e) => problems.push(e.message)); x.on("console", (m) => m.type() === "error" && !/401|Failed to load resource/.test(m.text()) && problems.push(m.text())); };
  listen(p);
  const get = async (path: string) => { const r = await desktop.request.get(`${base}/api${path}`); check(r.ok(), `${path} answered ${r.status()}`); return r.json(); };
  const api = async (path: string, data: object) => { const r = await desktop.request.post(`${base}/api${path}`, { data, headers: { origin: base } }); check(r.ok(), `${path} answered ${r.status()}`); return r.json(); };
  const find = async (q: string) => (await get(`/opportunities?per=50&q=${encodeURIComponent(q)}`)) as { total: number; groups: { key: string; total: number; items: any[] }[] };
  const count = async (key: string) => (await get("/opportunities")).groups.find((g: any) => g.key === key)?.total ?? 0;
  const toast = (t: string | RegExp) => p.locator(".toast", { hasText: t }).first().waitFor();
  const detail = p.locator("aside.detail");
  const go = async (path: string) => { await p.goto(base + path); await p.locator(".sidebar").waitFor(); await p.locator("[aria-busy=true]").waitFor({ state: "detached" }); };

  await step("Sign in by keyboard", async () => { await p.goto(base); await p.getByLabel("Password").waitFor(); await p.keyboard.type(password); await p.keyboard.press("Enter"); await p.getByRole("heading", { name: "To do" }).waitFor(); });

  if (part === "list") {
  await step("1. Save a link that can't be read, then log a past application, and find both after reload", async () => {
    await p.keyboard.press("n"); await p.keyboard.type("https://careers.nowhere-real.invalid/jobs/quantum-widget-intern"); await p.keyboard.press("Enter"); await toast("Saved");
    await p.keyboard.press("n"); await p.keyboard.type("Copy Editing Intern at Fable & Quill"); await p.getByLabel("Already applied").check(); await p.keyboard.press("Tab"); await p.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click(); await toast("Logged as applied");
    await go("/opportunities"); await p.getByLabel("Search opportunities").fill("fable quill"); await p.locator(".row", { hasText: "Copy Editing Intern" }).waitFor();
    await p.getByLabel("Search opportunities").fill("nowhere-real"); const row = p.locator(".row", { hasText: "nowhere-real" }); await row.waitFor(); await row.locator(".row-main").click(); await detail.getByText("Your link is saved.").waitFor({ timeout: 15_000 });
    const r = await find("fable quill"); check(r.total === 1 && r.groups.find((g) => g.items[0])!.items[0].status === "applied", "the logged application isn't marked applied");
    await p.keyboard.press("Escape"); await p.getByLabel("Search opportunities").fill(""); return "4 inputs to log an application, date left blank";
  });

  await step("2a. Search looks inside collapsed groups", async () => {
    await go("/opportunities"); const done = p.locator(".section", { hasText: "Finished" }).last(); check((await done.locator(".section-head").getAttribute("aria-expanded")) === "false", "Finished should start collapsed");
    const hidden = (await get("/opportunities?groupBy=lane&group=closed&limit=50&offset=60")).groups[0].items[0]; await p.getByLabel("Search opportunities").fill(`${hidden.title} ${hidden.organization}`);
    await p.locator(".row", { hasText: hidden.title }).first().waitFor(); await p.getByLabel("Search opportunities").fill("");
  });
  await step("2b. Switching List and Board keeps filters", async () => {
    await p.getByRole("button", { name: /^Filter/ }).click(); await p.locator(".filters").getByLabel("Type").selectOption("reu"); await p.keyboard.press("Escape");
    const n = async () => (await p.locator(".filter-line .muted").first().innerText()); await p.locator(".filter-line .muted").waitFor(); await p.waitForTimeout(250); const before = await n();
    await p.getByRole("button", { name: "Board" }).click(); await p.locator(".board").waitFor(); check((await n()) === before, "the match count changed"); check(await p.getByRole("button", { name: "Remove filter REUs" }).isVisible(), "the filter was dropped");
    await p.getByRole("button", { name: "Remove filter REUs" }).click(); return before;
  });
  await step("2c. Dragging a card updates counts, detail and Home, and Undo restores it", async () => {
    const lane = (t: string) => p.locator(".lane", { has: p.getByRole("heading", { name: t, exact: true }) }), card = lane("Shortlisted").locator(".card").first(), title = (await card.locator("b").first().innerText()).replace(" ★", ""), a = await count("shortlisted"), b = await count("preparing");
    const id = (await get("/opportunities?groupBy=stage")).groups.find((g: any) => g.key === "shortlisted").items[0].id;
    await card.dragTo(lane("Preparing"), { targetPosition: { x: 60, y: 30 } }); const ask = p.getByRole("dialog", { name: "Move to Preparing" }); if (await ask.isVisible().catch(() => false)) await ask.locator(".menu-item").first().click();
    await toast(/^Moved/); check((await count("shortlisted")) === a - 1 && (await count("preparing")) === b + 1, "counts didn't follow the move");
    await p.waitForFunction((n) => [...document.querySelectorAll(".lane")].some((l) => l.getAttribute("aria-label") === `Preparing, ${n}`), b + 1);
    check((await get(`/opportunities/${id}`)).group === "preparing", "the detail still shows the old stage");
    await p.locator(".toast", { hasText: "Moved" }).getByRole("button", { name: "Undo" }).click(); await toast("Undone"); check((await count("shortlisted")) === a && (await get(`/opportunities/${id}`)).group === "shortlisted", "Undo didn't restore the stage");
    await go("/"); return title;
  });
  await step("2d. Moving by keyboard changes Home", async () => {
    await go("/opportunities"); await p.getByRole("button", { name: "List", exact: true }).click(); await p.getByLabel("Search opportunities").fill("lakemont discrete"); const row = p.locator(".row", { hasText: `Summer` }).first(); await row.waitFor(); await p.waitForTimeout(300);
    await p.locator(".row", { hasText: "Ask Professor Ito" }).locator(".row-main").focus(); await p.keyboard.press("m"); const d = p.getByRole("dialog"); await d.getByRole("button", { name: "Withdrawn" }).click(); await toast(/Withdrawn/);
    check(!(await get("/home")).nextUp.some((i: any) => /Ito/.test(i.next.text)), "Home still lists a withdrawn application"); await p.locator(".toast").getByRole("button", { name: "Undo" }).first().click(); await toast("Undone");
    check((await get("/home")).nextUp.some((i: any) => /Ito/.test(i.next.text)), "Home didn't recover after Undo"); await p.getByLabel("Search opportunities").fill("");
  });

  await step("3. Three kinds of dates coexist, and finishing one leaves the others", async () => {
    const id = (await find("lakemont discrete")).groups.flatMap((g) => g.items).find((i) => i.group === "preparing").id; await go(`/opportunities?open=${id}`);
    for (const t of ["Deadline", "Recommendation due", "Follow up"]) check((await detail.locator(".dates li", { hasText: t }).count()) === 1, `${t} is missing`);
    await detail.getByLabel("Done: Recommendation due").click(); await toast("Done"); const ev = (await get(`/opportunities/${id}`)).events; check(ev.filter((e: any) => e.doneAt).length === 1 && ev.length === 3, "another date changed"); await detail.getByLabel("Done: Recommendation due").click(); await toast("Reopened"); await shot(p, "detail"); await p.keyboard.press("Escape"); await detail.waitFor({ state: "detached" });
  });

  await step("3b. Applied and Delete are one click on every row, with Undo, Deleted and Restore", async () => {
    await go("/opportunities"); const rows = p.locator(".section", { hasText: "Apply now" }).first().locator(".row"), row = rows.first(), title = (await row.locator(".row-title b").innerText()).trim(), item = (await get("/opportunities?groupBy=lane")).groups.find((g: any) => g.key === "apply").items[0], state = () => get(`/opportunities/${item.id}`);
    check(item.title === title, "the first row isn't what the server put first"); check((await row.locator(".row-actions").evaluate((e) => getComputedStyle(e).opacity)) === "1", "the buttons are hidden until you hover");
    await row.getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(/^Marked .* as applied/); check((await state()).status === "applied" && (await state()).appliedOn, "it isn't logged with a date");
    await p.locator(".toast", { hasText: "as applied" }).getByRole("button", { name: "Change date" }).click(); await p.getByRole("dialog", { name: "When did you apply?" }).getByRole("button", { name: "I don't remember" }).click(); await toast(/^Moved/); check((await state()).appliedUnknown, "the date didn't change");
    await p.locator(".toast").getByRole("button", { name: "Undo" }).last().click(); await toast("Undone"); await api("/bulk", { ids: [item.id], action: "status", status: item.status }); await go("/opportunities");
    await row.getByRole("button", { name: /^Delete / }).click(); await toast(/^Deleted/); check((await state()).archivedAt, "it wasn't deleted"); await shot(p, "deleted-toast"); await p.locator(".toast", { hasText: "Deleted" }).getByRole("button", { name: "Undo" }).click(); await toast("Undone"); check(!(await state()).archivedAt, "Undo didn't bring it back");
    await p.locator(".row-main").first().focus(); await p.keyboard.press("d"); await toast(/^Deleted/); check((await get("/opportunities?archived=1")).total === 1, "D didn't delete the row"); await p.locator(".row-main:focus").waitFor();
    await go("/deleted"); await p.locator(".row").first().waitFor(); check((await p.locator(".row").count()) === 1, "Deleted doesn't list it"); await p.locator(".row").getByRole("button", { name: "Restore" }).click(); await toast("Back on your list"); await p.getByText("Nothing deleted").waitFor(); return title;
  });
  await step("3c. Weak items are set aside with a reason, and one click clears them", async () => {
    const one = async (text: string, more: object) => { const { id } = await api("/quick-add", { text }); await desktop.request.patch(`${base}/api/opportunities/${id}`, { data: more, headers: { origin: base } }); return id as string; };
    const a = await one("Camp Counselor at Pine Hollow", { url: "https://example.com/camp", availability: "open" }), b = await one("Insight Webinar at Quillon", { url: "https://example.com/webinar", compensation: "Free (virtual)" });
    await go("/opportunities"); const skip = p.locator(".section", { has: p.getByRole("heading", { name: "Probably skip" }) }); await skip.locator(".section-head").click(); await skip.locator(".more button", { hasText: "more" }).click(); await skip.getByText("Camp or teaching job").first().waitFor(); await shot(p, "skip");
    await skip.locator(".row", { hasText: "Camp Counselor" }).getByRole("button", { name: /^Keep / }).click(); await toast("Starred"); check((await get(`/opportunities/${a}`)).lane !== "skip", "Keep didn't keep it");
    const n = (await get("/opportunities?groupBy=lane&group=skip")).groups[0].total; await skip.getByRole("button", { name: `Delete all ${n}` }).click(); await toast(/^Deleted/); check((await get(`/opportunities/${b}`)).archivedAt && !(await get(`/opportunities/${a}`)).archivedAt, "it deleted the wrong ones"); check(!(await get("/opportunities?groupBy=lane&group=skip")).groups[0].total, "some were left");
    await p.locator(".toast", { hasText: "Deleted" }).getByRole("button", { name: "Undo" }).click(); await toast("Undone"); check((await get("/opportunities?archived=1")).total === 0, "Undo didn't bring them all back"); await api("/bulk", { ids: [a, b], action: "archive" }); await api("/bulk", { ids: [a, b], action: "purge" }); return `${n} set aside`;
  });
  await step("3d. Coming back from an application asks whether you applied", async () => {
    await desktop.route("https://example.com/**", (r) => r.fulfill({ body: "<h1>Apply here</h1>", contentType: "text/html" })); await go("/opportunities"); const row = p.locator(".section", { hasText: "Apply now" }).first().locator(".row").nth(1), title = (await row.locator(".row-title b").innerText()).trim();
    const [site] = await Promise.all([desktop.waitForEvent("page"), row.getByRole("link", { name: /^Apply: / }).click()]); await p.waitForTimeout(3100); await site.close(); await p.bringToFront(); await p.evaluate(() => dispatchEvent(new Event("focus")));
    const ask = p.getByRole("region", { name: "Did you apply?" }); await ask.waitFor(); await shot(p, "asked"); await ask.getByRole("button", { name: "Yes, applied" }).click(); await toast(/^Marked .* as applied/); await ask.waitFor({ state: "detached" }); await p.locator(".toast").getByRole("button", { name: "Undo" }).last().click(); await toast("Undone"); return title;
  });
  await step("3e. Going through applications one at a time, by keyboard", async () => {
    await go("/"); await p.getByRole("button", { name: "Start applying" }).click(); const card = p.locator(".focus-card"), name = () => card.getAttribute("aria-label"); await card.waitFor(); const q = (await get("/queue")).items, first = await name(); check(first === q[0].title, "it doesn't start with the top one"); await shot(p, "focus");
    await p.keyboard.press("s"); await p.getByText(`2 of ${q.length}`).waitFor(); const second = q[1]; await p.keyboard.press("a"); await toast(/^Marked .* as applied/); await p.getByText(`3 of ${q.length}`).waitFor(); await p.getByText("1 applied").waitFor();
    await p.locator(".toast", { hasText: "as applied" }).getByRole("button", { name: "Undo" }).click(); await toast("Undone"); await p.getByText(`2 of ${q.length}`).waitFor(); check((await name()) === second.title, "Undo didn't go back to it"); await card.getByRole("button", { name: "I applied" }).waitFor();
    await p.keyboard.press("Escape"); await p.getByRole("heading", { name: "Apply next" }).waitFor(); return `${q.length} lined up`;
  });

  }
  if (part === "pages") {
  await step("4. Applying to, saving and removing listings takes them out of Discover and Home", async () => {
    await go("/discover"); const first = p.locator(".match", { hasText: "Machine Learning Research Intern" }); await first.getByRole("button", { name: /^Save / }).click(); await toast("Saved to your list"); await first.getByRole("button", { name: /^Saved: / }).waitFor();
    const second = p.locator(".match", { hasText: "First-Year Trading Program" }); await second.getByRole("button", { name: /^Not for me/ }).click(); await toast("Removed"); await second.waitFor({ state: "detached" });
    await p.getByRole("button", { name: "Everything" }).click(); const third = p.locator(".match", { hasText: "Summer Combinatorics Program" }); await third.getByRole("button", { name: /^Mark .* as applied$/ }).click(); await toast(/^Marked .* as applied/); await third.getByRole("button", { name: /^Applied: / }).waitFor(); await go("/discover"); await p.locator(".match").first().waitFor(); check((await first.count()) + (await third.count()) === 0, "something already on the list is still suggested"); const sent = await find("hartwell combinatorics"); check(sent.total === 1 && sent.groups.find((g) => g.items.length)!.items[0].status === "applied", "applying from Discover didn't log it once");
    const worth = (await get("/home")).worth.filter((m: any) => m.from === "discovery").map((m: any) => m.title); check(!worth.includes("Machine Learning Research Intern") && !worth.includes("First-Year Trading Program"), "Home still suggests one of them"); check((await find("sablewood")).total === 1, "saving didn't make exactly one record");
  });

  await step("4b. One-tap filters narrow Discover and your own list, and combine", async () => {
    const quick = p.getByRole("group", { name: "Quick filters" }), titles = () => p.locator(".match-title").allInnerTexts(), settle = () => p.waitForTimeout(350);
    await go("/discover"); await p.getByRole("button", { name: "Everything" }).click(); await settle(); const all = await p.locator(".match").count(); await quick.getByRole("button", { name: "Underclassmen only" }).click(); await settle();
    const under = (await get("/discover?audience=under")).total, shown = await p.locator(".match").count(); check(shown === under && shown > 0 && shown < all, `showed ${shown} of ${all}, expected ${under}`);
    await quick.getByRole("button", { name: "Underclassmen only" }).click(); await quick.getByRole("button", { name: "Startups" }).click(); await quick.getByRole("button", { name: "Travel or housing help" }).click(); await settle();
    const both = (await titles()).join("|"); check(both.split("|").sort().join("|") === "Founding Team Intern|Software Engineering Intern", `startups with help showed ${both}`); await shot(p, "quick");
    await go("/opportunities"); const total = (await get("/opportunities")).total; await quick.getByRole("button", { name: "Underclassmen only" }).click(); await p.locator(".filter-line .muted").waitFor(); await settle();
    const n = (await get("/opportunities?audience=under")).total; check(n < total && (await p.locator(".filter-line .muted").first().innerText()).startsWith(String(n)), "the list count doesn't match the filter"); await quick.getByRole("button", { name: "Underclassmen only" }).click(); return `${shown} of ${all} listings are for underclassmen`;
  });
  await step("4c. The page can be plain black or plain white, and remembers which", async () => {
    await go("/settings/look"); const page = async () => { await p.waitForTimeout(100); return p.evaluate(() => getComputedStyle(document.body).backgroundColor); };
    const group = p.getByRole("group", { name: "Appearance" }); await group.getByRole("button", { name: "Black" }).click(); await p.reload(); await group.waitFor(); const dark = await page(); check((await p.evaluate(() => document.documentElement.dataset.theme)) === "dark", "black wasn't kept after a reload");
    await group.getByRole("button", { name: "White" }).click(); const light = await page(); check(dark === "rgb(0, 0, 0)" && light === "rgb(255, 255, 255)", `the page is ${dark} and ${light}`); await group.getByRole("button", { name: "Match my device" }).click(); 
  });

  await step("5a. An email about an untracked application adds one record", async () => {
    await go("/updates"); const u = p.locator(".update", { hasText: "Copperworks" }); await u.getByRole("button", { name: "Add as applied" }).click(); await toast("Updated"); await u.waitFor({ state: "detached" });
    const r = await find("copperworks"); check(r.total === 1, `found ${r.total} records`); check(r.groups.find((g) => g.items.length)!.items[0].status === "applied", "it isn't marked applied");
  });
  await step("5b. Importing the same spreadsheet twice adds nothing the second time", async () => {
    const csv = join(dir, "tracker.csv"); writeFileSync(csv, "Name,Company,Applied,Deadline,Link,Notes\nData Platform Intern,Wrenfield,TRUE,1/15/2027,https://example.com/wrenfield,Referred by a friend\nGeometry Summer School,Ostrava Institute,FALSE,sometime in March,https://example.com/ostrava,\nBioinformatics Intern,Thistle Bio,FALSE,2/28/2027,https://example.com/thistle,\n");
    const total = (await get("/opportunities")).total, load = async () => { await go("/import"); await p.locator("input[type=file]").setInputFiles(csv); await p.getByRole("button", { name: "Preview import" }).click(); await p.locator(".preview").waitFor(); };
    await load(); await shot(p, "import"); const applied = p.locator(".unclear", { hasText: "Your status" }); if (await applied.count()) await applied.first().locator("select").selectOption("applied"); await p.getByRole("button", { name: /^Import \d+ items/ }).click(); await p.getByRole("heading", { name: "Import finished" }).waitFor(); check((await get("/opportunities")).total === total + 3, `added ${(await get("/opportunities")).total - total}, expected 3`);
    await load(); await p.getByRole("button", { name: /^Import \d+ items/ }).click(); await p.getByRole("heading", { name: "Import finished" }).waitFor(); check((await get("/opportunities")).total === total + 3, "the second import added copies");
  });

  await step("5c. An application that went quiet asks for a follow-up, and saying you did it settles it", async () => {
    const ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10), { id } = await api("/quick-add", { text: "Quiet Reef Intern at Saltmarsh" }); await api("/bulk", { ids: [id], action: "status", status: "applied", appliedOn: ago(30) }); await go(`/applications?open=${id}`);
    const box = detail.locator(".next-box"); await box.getByText("Follow up with Saltmarsh").waitFor(); await box.getByText("No reply since you applied on ").waitFor(); await shot(p, "nudge"); await box.getByRole("button", { name: "I followed up" }).click(); await toast("Followed up"); await detail.locator(".dates .done", { hasText: "Follow up" }).waitFor();
    check(!(await get(`/opportunities/${id}`)).next.nudge, "it still asks"); await p.keyboard.press("Escape"); const mine = (await get("/home")).nextUp.filter((i: any) => i.next.nudge).length; check(mine >= 1 && mine <= 3, `Home shows ${mine} nudges`); return `${mine} on Home`;
  });
  await step("5d. A date with a time goes to your calendar as a file, once for each date", async () => {
    const { id } = (await find("lakemont discrete")).groups.flatMap((g) => g.items).find((i) => i.group === "preparing"), on = (await get(`/opportunities/${id}`)).events.find((e: any) => e.type === "deadline"); await go("/calendar"); await p.getByRole("button", { name: "Agenda" }).click();
    const line = p.locator(".agenda-days li", { hasText: "Discrete Mathematics REU" }).filter({ hasText: "Deadline, 5 pm" }), save = async (click: () => Promise<unknown>) => { const [d] = await Promise.all([p.waitForEvent("download"), click()]); check(/^shortlist-calendar-[\d-]+\.ics$/.test(d.suggestedFilename()), d.suggestedFilename()); return readFileSync((await d.path())!, "utf8").replace(/\r\n /g, ""); };
    await line.getByRole("button", { name: /^Add to your calendar/ }).click(); await p.getByText("Which calendar do you use?").waitFor(); await shot(p, "calendar"); const one = await save(() => p.getByRole("button", { name: "Apple Calendar" }).click()), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const x of [`DTSTART;TZID=${zone}:${on.date.replace(/-/g, "")}T170000\r\n`, "SUMMARY:Deadline: Discrete Mathematics REU\\, Lakemont College\r\n", "TRIGGER:-P1D\r\n"]) check(one.includes(x), `the file has no ${x.trim()}`); check(one.split("BEGIN:VEVENT").length === 2, "more than one date");
    const all = await save(() => p.getByRole("button", { name: "Add every date to your calendar" }).click()), ids = [...all.matchAll(/^UID:(.*)$/gm)].map((m) => m[1]); check(ids.length > 20 && new Set(ids).size === ids.length, `${ids.length} dates, ${new Set(ids).size} different`); return `${ids.length} dates`;
  });

  await step("6. A lost server shows a clear message, keeps the page, and recovers", async () => {
    await go("/opportunities"); await desktop.route("**/api/bulk", (r) => r.abort()); await p.locator(".row").first().getByRole("button", { name: /^Delete / }).click(); await p.locator(".toast.error", { hasText: "isn't answering" }).waitFor(); check((await p.locator(".row").count()) > 5, "the list disappeared"); await desktop.unroute("**/api/bulk");
  });

  await step("7a. Keyboard: palette search, arrow through rows, close and return focus", async () => {
    await go("/"); await p.keyboard.press("ControlOrMeta+k"); await p.keyboard.type("tidewater"); await p.getByRole("option", { name: /Machine Learning Intern/ }).first().waitFor(); await shot(p, "palette"); await p.keyboard.press("Enter"); await detail.waitFor(); await detail.getByRole("heading", { name: "History" }).waitFor(); await p.keyboard.press("Escape"); await detail.waitFor({ state: "detached" });
    await go("/opportunities"); await p.locator(".row-main").first().focus(); await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter"); await detail.waitFor(); await p.keyboard.press("Escape"); await detail.waitFor({ state: "detached" }); await p.waitForTimeout(80); check(await p.evaluate(() => document.activeElement?.classList.contains("row-main")), "focus didn't return to the row");
  });
  await step("7b. Stays quick with 530+ records", async () => {
    await go("/opportunities"); const total = (await get("/opportunities")).total, time = async (work: () => Promise<unknown>) => { const t = performance.now(); await work(); return Math.round(performance.now() - t); };
    const apiMs = await time(() => get("/opportunities")), search = await time(async () => { await p.getByLabel("Search opportunities").fill("kestrel"); await p.locator(".filter-line", { hasText: "match" }).waitFor(); await p.waitForFunction(() => { const r = [...document.querySelectorAll(".row-title small")]; return r.length > 0 && r.every((x) => /kestrel/i.test(x.textContent!)); }); }); await p.getByLabel("Search opportunities").fill("");
    await p.waitForTimeout(300); await p.getByLabel("Group by").selectOption("stage"); const head = p.locator(".section-head", { hasText: "Saved" }); await head.click(); const more = p.locator(".section", { has: head }).locator(".more button").first(); const all = await time(async () => { for (let i = 0; i < 8 && (await more.isVisible()); i++) { if (!/more/.test(await more.innerText())) break; const n = await p.locator(".row").count(); await more.click(); await p.waitForFunction((k) => document.querySelectorAll(".row").length > k && ![...document.querySelectorAll(".more button")].some((b) => b.textContent === "Loading…"), n); } }); const rows = await p.locator(".row").count(); check(rows > 200, `only ${rows} rows opened`); check(apiMs < 500 && search < 1500, `list ${apiMs} ms, search ${search} ms`);
    await go("/opportunities"); return `${total} records, list ${apiMs} ms, search ${search} ms, ${rows} rows opened in ${all} ms`;
  });

  }
  if (part === "audit") {
  // Every page at desktop and phone size, light and dark: no sideways scrolling, readable contrast, named controls.
  const state = await desktop.storageState(), PAGES = ["/", "/discover", "/opportunities", "/applications", "/calendar", "/updates", "/import", "/deleted", "/apply", "/settings/profile", "/settings/sources", "/settings/gmail", "/settings/email", "/settings/reminders", "/settings/look", "/settings/data"];
  const item = (await find("lakemont discrete")).groups.flatMap((g) => g.items).find((i) => i.group === "preparing").id;
  const audit = async (c: BrowserContext, label: string) => {
    const x = await c.newPage(), bad: string[] = []; x.setDefaultTimeout(8000); listen(x);
    const look = async (name: string) => { await shot(x, `${label}-${name}`); for (const f of await x.evaluate(inspect, label.startsWith("phone"))) bad.push(`${label} ${name}: ${f}`); };
    for (const path of PAGES) { await x.goto(base + path); await x.locator("main h1").waitFor(); await x.locator("[aria-busy=true]").waitFor({ state: "detached" }); await x.waitForTimeout(120); await look(path.slice(1).replace("/", "-") || "home"); }
    await x.goto(`${base}/opportunities`); await x.getByRole("button", { name: "Board" }).click(); await x.locator(".board .card").first().waitFor(); await look("board"); await x.getByRole("button", { name: "List", exact: true }).click();
    await x.goto(`${base}/opportunities?open=${item}`); await x.locator(".detail .timeline").waitFor(); await look("detail"); await x.keyboard.press("Escape"); await x.getByRole("button", { name: "Add", exact: true }).click(); await x.locator("dialog[open]").waitFor(); await look("add"); await x.keyboard.press("Escape");
    await x.getByRole("button", { name: /^Notifications/ }).click(); await x.locator(".inbox .note").first().waitFor(); await x.waitForTimeout(400); await look("inbox"); await c.close(); return bad;
  };
  await step("7c. Every page at desktop and phone size, light and dark", async () => {
    const mk = (phone: boolean, colorScheme: "light" | "dark") => browser.newContext({ storageState: state, colorScheme, reducedMotion: "reduce", ...(phone ? { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 820 } }) });
    const bad = (await Promise.all([audit(await mk(false, "light"), "desktop-light"), audit(await mk(false, "dark"), "desktop-dark"), audit(await mk(true, "light"), "phone-light"), audit(await mk(true, "dark"), "phone-dark")])).flat();
    if (shots) writeFileSync(join(shots, "findings.txt"), [...new Set(bad)].join("\n")); check(!bad.length, `${bad.length} findings\n${[...new Set(bad)].join("\n")}`); return `${PAGES.length + 4} screens in 4 setups`;
  });
  }
  await step("No errors in the browser console", async () => check(!problems.length, [...new Set(problems)].slice(0, 5).join("\n")));
  await browser.close();
}
async function shot(x: Page, name: string) { if (shots) await x.screenshot({ path: join(shots, `${name}.png`) }); }

/** Runs inside the page. */
function inspect(phone: boolean): string[] {
  const out: string[] = [], seen = (e: Element) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
  const over = document.scrollingElement!.scrollWidth - innerWidth; if (over > 1) out.push(`scrolls sideways by ${over}px`);
  const rgba = (c: string) => { const cv = ((window as any).__c ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })); cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] as number[]; };
  const mix = (a: number[], b: number[]) => [0, 1, 2].map((i) => a[i]! * a[3]! + b[i]! * (1 - a[3]!)).concat(1), lum = (c: number[]) => { const f = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0]! + 0.7152 * f[1]! + 0.0722 * f[2]!; };
  const back = (e: Element | null): number[] => { const stack: number[][] = []; for (let n = e; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3]! > 0) stack.push(c); if (c[3]! >= 0.99) break; } return stack.reverse().reduce((b, c) => mix(c, b), rgba(getComputedStyle(document.body).backgroundColor)); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), found = new Set<string>();
  for (let t = walk.nextNode(); t; t = walk.nextNode()) { const e = t.parentElement!; if (!t.textContent!.trim() || !seen(e) || e.closest("[disabled],.settled,.done,.sr,option,script,style,.other")) continue; const s = getComputedStyle(e), bg = back(e), fg = mix(rgba(s.color), bg), a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.6 && +s.fontWeight >= 700); if (ratio < (big ? 3 : 4.5)) found.add(`low contrast ${ratio.toFixed(1)} on ${e.tagName.toLowerCase()}.${e.className || e.parentElement!.className} "${t.textContent!.trim().slice(0, 24)}"`); }
  out.push(...[...found].slice(0, 6));
  for (const e of document.querySelectorAll<HTMLElement>("button,a[href],input,select,textarea")) { if (!seen(e)) continue; const name = e.getAttribute("aria-label") || (e as HTMLInputElement).labels?.length || e.textContent!.trim() || e.title; if (!name) out.push(`unnamed ${e.tagName.toLowerCase()}.${e.className}`); }
  // A button can be drawn small and still take taps from around it, so this looks at where 32 by 32 pixels of taps really land.
  const roomy = (e: HTMLElement) => { const y = scrollY; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(), x = r.left + r.width / 2, m = r.top + r.height / 2, all = [-15.5, 0, 15.5].flatMap((dx) => [-15.5, 0, 15.5].map((dy) => document.elementFromPoint(x + dx, m + dy))).every((t) => !!t && e.contains(t)); scrollTo(0, y); return all; };
  if (phone) for (const e of document.querySelectorAll<HTMLElement>("main .btn,main .icon-btn,.sidebar li a,.detail .icon-btn,.dialog .btn")) { const r = e.getBoundingClientRect(); if (seen(e) && (r.height < 32 || r.width < 32) && !roomy(e)) out.push(`small target ${Math.round(r.width)}x${Math.round(r.height)} ${e.className} "${(e.getAttribute("aria-label") || e.textContent!).slice(0, 20)}"`); }
  return out;
}

const began = performance.now();
let failed = true;
try { await main(); failed = results.some((r) => !r.ok); } catch (e) { console.error((e as Error).message); }
finally { server.kill(); rmSync(dir, { recursive: true, force: true }); console.log(`\n${results.filter((r) => r.ok).length} of ${results.length} ${part} checks passed in ${((performance.now() - began) / 1000).toFixed(1)} s`); process.exit(failed ? 1 : 0); }
