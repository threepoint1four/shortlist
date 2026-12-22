import { describe, expect, test } from "vitest";
import { strToU8, zipSync } from "fflate";
import { client, makeCtx } from "./helpers.ts";
import { all, insert, one } from "../server/db.ts";
import { classify, ingestEmail, scanGmail, type Email } from "../server/gmail.ts";
import { commit, exportCsv, guessMapping, parseCsv, parseXlsx, preview, storeImport } from "../server/importer.ts";
import { finishConnect, startConnect } from "../server/google.ts";
import { DEFAULTS, getSettings, saveSettings, setRaw } from "../server/settings.ts";
import { due, execute, runNow, startOver } from "../server/scheduler.ts";
import { UncertainSend } from "../server/context.ts";

const setup = async () => { const m = makeCtx(); return { ...m, api: await client(m.ctx) }; };
const mail = (o: Partial<Email> = {}): Email => ({ id: "m1", from: "Acme Recruiting <no-reply@greenhouse.io>", subject: "Thank you for applying to Acme", body: "Hi, thank you for applying to Acme. We have received your application for the Software Engineer Intern position. If selected, we may invite you to an interview.", at: "2027-01-05T15:00:00.000Z", ...o });

describe("email", () => {
  test("messages are read for what they say", () => {
    expect(classify(mail())).toMatchObject({ kind: "confirmation", organization: "Acme", title: "Software Engineer Intern" });
    expect(classify(mail({ subject: "Update on your application", body: "Thank you for applying to Acme. Unfortunately, we will not be moving forward with your application." }))!.kind).toBe("rejection");
    expect(classify(mail({ subject: "Next steps", body: "We'd like to invite you to a phone interview for your application to Acme." }))!.kind).toBe("interview");
    expect(classify(mail({ subject: "Acme coding assessment", body: "Please complete the online assessment for your application to Acme within 7 days." }))!.kind).toBe("assessment");
    expect(classify(mail({ subject: "Your application is incomplete", body: "Your application to Acme is missing one letter of recommendation." }))!.kind).toBe("documents");
  });
  test("recruiting mail is not proof of submission", () => {
    expect(classify(mail({ subject: "New jobs for you", body: "We're hiring! Apply now to our Software Engineer Intern role. Start your application today." }))).toBeNull();
    expect(classify(mail({ subject: "Acme invites you to apply", body: "We encourage you to apply. Thank you for your interest in Acme." }))).toBeNull();
    expect(classify(mail({ subject: "Lunch?", body: "Want to grab lunch tomorrow?" }))).toBeNull();
  });
  test("an untracked confirmation offers a new item, and logging it by hand first still leaves one record", async () => {
    const { ctx, api } = await setup();
    ingestEmail(ctx, mail()); ingestEmail(ctx, mail()); ingestEmail(ctx, mail({ id: "m2" }));
    const s = await api.get("/api/suggestions");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ match: null, change: "Add as applied" });
    expect(all(ctx.db, "SELECT 1 FROM opportunities")).toHaveLength(0);
    const { id } = await api.post("/api/quick-add", { text: "Software Engineer Intern at Acme", status: "interested" });
    const r = await api.post(`/api/suggestions/${s[0].id}`, { action: "confirm" });
    expect(r.opportunityId).toBe(id);
    expect(all(ctx.db, "SELECT status FROM opportunities")).toEqual([{ status: "applied" }]);
    await api.post(`/api/suggestions/${s[0].id}`, { action: "confirm" });
    expect(all(ctx.db, "SELECT 1 FROM opportunities")).toHaveLength(1);
  });
  test("already logged as applied clears the suggestion, and old mail never moves work backwards", async () => {
    const { ctx, api } = await setup();
    ingestEmail(ctx, mail());
    const { id } = await api.post("/api/quick-add", { text: "Software Engineer Intern at Acme", status: "applied" });
    expect(await api.get("/api/suggestions")).toHaveLength(0);
    await api.post("/api/bulk", { ids: [id], action: "status", status: "interview" });
    expect(ingestEmail(ctx, mail({ id: "old", subject: "Acme assessment", body: "Please complete the online assessment for your application to Acme for the Software Engineer Intern position.", at: "2026-12-01T00:00:00.000Z" }))).toBe(false);
    expect((await api.get(`/api/opportunities/${id}`)).status).toBe("interview");
  });
  test("two roles at one organization ask which one", async () => {
    const { ctx, api } = await setup();
    await api.post("/api/quick-add", { text: "Data Intern at Acme" }); await api.post("/api/quick-add", { text: "Design Intern at Acme" });
    ingestEmail(ctx, mail({ body: "Thank you for applying to Acme. We received your application." }));
    const [s] = await api.get("/api/suggestions");
    expect(s.match).toBeNull();
    expect(s.options).toHaveLength(2);
  });
  test("connecting asks for read-only access and stores the token encrypted; scans don't repeat", async () => {
    const { ctx, api } = await setup();
    ctx.googleFetch = (async (u: string) => {
      const j = (x: unknown) => new Response(JSON.stringify(x));
      if (u.includes("/token")) return j({ access_token: "at", refresh_token: "refresh-secret", scope: "https://www.googleapis.com/auth/gmail.readonly" });
      if (u.includes("/profile")) return j({ emailAddress: "me@example.com" });
      if (u.includes("/messages?")) return j({ messages: [{ id: "g1" }] });
      return j({ id: "g1", internalDate: String(Date.parse("2027-01-05")), payload: { mimeType: "text/plain", headers: [{ name: "From", value: mail().from }, { name: "Subject", value: mail().subject }], body: { data: Buffer.from(mail().body).toString("base64url") } } });
    }) as any;
    const url = new URL(startConnect(ctx, "gmail"));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    await finishConnect(ctx, url.searchParams.get("state")!, "code");
    await expect(finishConnect(ctx, url.searchParams.get("state")!, "code")).rejects.toThrow(/expired/);
    expect(one(ctx.db, "SELECT token FROM connections")!.token).not.toContain("refresh-secret");
    expect(await scanGmail(ctx)).toEqual({ checked: 1, found: 1 });
    expect(await scanGmail(ctx)).toEqual({ checked: 1, found: 0 });
    expect(JSON.stringify(await api.get("/api/settings"))).not.toContain("refresh-secret");
    expect(JSON.stringify(await api.get("/api/export/everything.json"))).not.toMatch(/refresh-secret|password_hash/);
  });
});

const CSV = `Name,Company,Category,Link,Applied,Status,Deadline,Priority,Pay
"Software Intern, Platform",Acme,Software engineering,https://acme.example/jobs/1,TRUE,Closed,"Jan 5, 2027",High,$50/hr
Math REU,Example College,REU,"=HYPERLINK(""https://math.example.edu/reu"",""site"")",FALSE,Open,2/15/2027,,
Quant Intern,Beta,Quantitative finance,,FALSE,Applied,March 3,,
Unclear Lab,Gamma,,,FALSE,,TBD,,`;
describe("import", () => {
  test("availability and submission stay separate, conflicts are flagged, and repeats add nothing", async () => {
    const { ctx, api } = await setup(), t = [{ name: "Opportunities", rows: parseCsv(CSV) }, { name: "Deadlines", rows: parseCsv("Date,Event\n\"Jan 25, 2027\",Math REU Example College rec letter due\n\"Feb 2, 2027\",Something else entirely") }];
    const imp = storeImport(ctx, "tracker", t), maps = t.map(guessMapping);
    expect(maps.map((m) => m.kind)).toEqual(["opportunities", "calendar"]);
    const p = preview(ctx, t, maps), by = (s: string) => p.find((r) => r.title.startsWith(s))!;
    expect(by("Software")).toMatchObject({ status: "applied", availability: "closed", priority: "starred", action: "create", appliedOn: null });
    expect(by("Math REU")).toMatchObject({ status: "saved", availability: "open", appliedKnown: false, fields: { url: "https://math.example.edu/reu" } });
    expect(by("Quant")).toMatchObject({ action: "review", unclear: [{ type: "deadline", raw: "March 3", why: "No year given" }] });
    expect(by("Quant").flags.join()).toMatch(/isn't checked/);
    expect(p.filter((r) => r.kind === "event").map((r) => [r.action, r.dates[0]!.type])).toEqual([["merge", "recommendation"], ["review", "deadline"]]);
    const choices = { [by("Quant").key]: { action: "create" as const, dates: { 0: "2027-03-03" } } };
    expect(commit(ctx, imp.id, maps, choices)).toMatchObject({ created: 4, dates: 4, unresolved: 1 });
    const count = () => [one(ctx.db, "SELECT COUNT(*) n FROM opportunities")!.n, one(ctx.db, "SELECT COUNT(*) n FROM events")!.n];
    const before = count(), again = storeImport(ctx, "tracker", t);
    expect(commit(ctx, again.id, maps, choices)).toMatchObject({ created: 0, updated: 0, dates: 0 });
    expect(count()).toEqual(before);
    const id = one(ctx.db, "SELECT id FROM opportunities WHERE title='Math REU'")!.id;
    expect((await api.get(`/api/opportunities/${id}`)).events.map((e: any) => e.type)).toEqual(["recommendation", "deadline"]);
    const back = parseCsv(exportCsv(ctx, "opportunities"));
    expect(back).toHaveLength(5);
    expect(back[1]!.some((c) => c.v === "Software Intern, Platform")).toBe(true);
  });
  test("workbooks keep checkboxes, dates, and links behind text", () => {
    const x = (s: string) => strToU8(`<?xml version="1.0"?>${s}`), R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const buf = zipSync({
      "xl/workbook.xml": x(`<workbook ${R}><sheets><sheet name="Main" sheetId="1" r:id="rId1"/></sheets></workbook>`), "xl/_rels/workbook.xml.rels": x(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
      "xl/styles.xml": x(`<styleSheet><numFmts><numFmt numFmtId="164" formatCode="m/d/yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`), "xl/sharedStrings.xml": x(`<sst><si><t>Name</t></si><si><t>Applied</t></si><si><t>Deadline</t></si><si><r><t>Math </t></r><r><t>REU</t></r></si></sst>`),
      "xl/worksheets/sheet1.xml": x(`<worksheet ${R}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" s="1"><v>46433</v></c></row></sheetData><hyperlinks><hyperlink ref="A2" r:id="h1"/></hyperlinks></worksheet>`),
      "xl/worksheets/_rels/sheet1.xml.rels": x(`<Relationships><Relationship Id="h1" Target="https://math.example.edu/"/></Relationships>`),
    });
    expect(parseXlsx(buf)[0]!.rows[1]).toEqual([{ v: "Math REU", link: "https://math.example.edu/" }, { v: "TRUE", bool: true }, { v: "2027-02-15" }]);
  });
  test("exported cells can't run as formulas", async () => {
    const { ctx, api } = await setup();
    await api.post("/api/quick-add", { text: "=HYPERLINK(1) thing" });
    expect(exportCsv(ctx, "opportunities")).toContain("'=HYPERLINK(1) thing");
  });
});

describe("schedule", () => {
  const digestOn = (ctx: any) => { saveSettings(ctx.db, {}); setRaw(ctx.db, "settings", { ...getSettings(ctx.db), discoveryEnabled: false, digest: { ...DEFAULTS.digest, enabled: true, verified: true, address: "me@example.com" } }); };
  const work = async (ctx: any) => { for (const d of due(ctx)) await execute(ctx, d.kind, d.slot); };
  test("one weekly email, however often the job runs", async () => {
    const { ctx, clock, sent, mail: m } = await setup();
    digestOn(ctx);
    clock.now = new Date("2027-01-10T22:59:00Z"); await work(ctx); expect(sent).toHaveLength(0);
    m.fail = new Error("refused"); clock.now = new Date("2027-01-10T23:01:00Z"); await work(ctx); expect(sent).toHaveLength(0);
    m.fail = null; clock.now = new Date("2027-01-10T23:20:00Z"); await work(ctx); await work(ctx); expect(sent).toHaveLength(1);
    saveSettings(ctx.db, { timezone: "America/Los_Angeles" }); clock.now = new Date("2027-01-11T02:30:00Z"); await work(ctx); expect(sent).toHaveLength(1);
    clock.now = new Date("2027-01-18T02:30:00Z"); await work(ctx); expect(sent).toHaveLength(2);
  });
  test("an uncertain send is not repeated", async () => {
    const { ctx, clock, sent, mail: m } = await setup();
    digestOn(ctx); m.fail = new UncertainSend("dropped"); clock.now = new Date("2027-01-10T23:01:00Z"); await work(ctx);
    m.fail = null; clock.now = new Date("2027-01-11T01:00:00Z"); await work(ctx); expect(sent).toHaveLength(0);
  });
  test("work interrupted by a restart is picked up again, and a finished slot is not", async () => {
    const { ctx, clock } = await setup();
    insert(ctx.db, "runs", { id: "x", kind: "reminders", slot: "2027-01-11T10", status: "running", started_at: "2027-01-11T14:50:00.000Z", lease_until: "2027-01-11T14:52:00.000Z" });
    expect(await execute(ctx, "reminders", "2027-01-11T10")).toMatchObject({ status: "done" });
    expect(await execute(ctx, "reminders", "2027-01-11T10")).toBeNull();
    clock.now = new Date("2027-01-11T11:59:00Z"); expect(due(ctx).map((d) => d.kind)).not.toContain("discovery");
    clock.now = new Date("2027-01-11T12:00:00Z"); expect(due(ctx)).toContainEqual({ kind: "discovery", slot: "2027-01-11" });
  });
  test("in the browser version, work cut off by closing the page starts over the next time it's opened", async () => {
    const { ctx } = await setup(), cut = (id: string, slot: string, status: string) => insert(ctx.db, "runs", { id, kind: "discovery", slot, status, started_at: "2027-01-11T14:59:00.000Z", lease_until: status === "running" ? "2027-01-11T15:19:00.000Z" : null });
    cut("a", "listings:today", "running"); cut("b", "listings:yesterday", "done");
    insert(ctx.db, "jobs", { id: "j", kind: "extract", payload: "{}", run_after: "2027-01-11T14:59:00.000Z", attempts: 1, lease_until: "2027-01-11T15:02:00.000Z", created_at: "2027-01-11T14:59:00.000Z" });
    expect(await execute(ctx, "discovery", "listings:today")).toBeNull(); await expect(runNow(ctx, "discovery")).rejects.toThrow("already running");
    startOver(ctx.db);
    expect(one(ctx.db, "SELECT attempts, lease_until FROM jobs")).toEqual({ attempts: 0, lease_until: null });
    expect(await execute(ctx, "discovery", "listings:today")).toMatchObject({ status: "done" }); expect(await execute(ctx, "discovery", "listings:yesterday")).toBeNull();
  });
  test("the address is verified by code before anything can be sent", async () => {
    const { ctx, api, sent } = await setup();
    expect((await api.call("PATCH", "/api/settings", { digest: { enabled: true, verified: true, address: "x@y.co" } })).status).toBe(400);
    await api.post("/api/digest/verify", { address: "me@example.com" });
    expect((await api.call("POST", "/api/digest/confirm", { code: "nope" })).status).toBe(400);
    await api.post("/api/digest/confirm", { code: sent[0]!.subject.slice(0, 6) });
    expect((await api.patch("/api/settings", { digest: { enabled: true } })).settings.digest).toMatchObject({ enabled: true, address: "me@example.com" });
    expect((await api.get("/api/digest/preview")).html).toContain("Shortlist");
  });
});
