// Paths that need a key or an account when live, checked here against stand-ins.
import { describe, expect, test } from "vitest";
import { client, makeCtx } from "./helpers.ts";
import { all, insert, one } from "../server/db.ts";
import { finishConnect, startConnect } from "../server/google.ts";
import { runDiscovery } from "../server/discovery.ts";
import { extractInto } from "../server/extract.ts";
import type { AiFacts } from "../server/ai.ts";

const setup = async () => { const m = makeCtx(); return { ...m, api: await client(m.ctx) }; };
const blank: AiFacts = { title: null, organization: null, location: null, compensation: null, season: null, eligibility: null, requirements: null, summary: null, deadline: null, opening: null, rolling: null };
const PAGE = `<html><body><main><h1>Harbor Summer Scholars</h1><p>Scholars work with a mentor for ten weeks and present at the end of the program. Housing is provided on campus for everyone who joins us.</p><p>Applicants should be curious about mathematics. Submissions received up to February 20, 2027 will be read by the committee.</p></main></body></html>`;

describe("AI reading", () => {
  const read = async (ai: any) => {
    const { ctx, pages, api } = await setup(); ctx.ai = ai; pages.set("https://harbor.example.edu/scholars", PAGE);
    const { id } = await api.post("/api/quick-add", { text: "https://harbor.example.edu/scholars" }); await extractInto(ctx, id);
    return api.get(`/api/opportunities/${id}`);
  };
  test("keeps only what the page really says, and leaves it for review", async () => {
    const o = await read({ extract: async () => ({ ...blank, eligibility: "Applicants should be curious about mathematics.", deadline: "Submissions received up to February 20, 2027 will be read by the committee.", compensation: "$9,000 stipend", opening: "Applications open January 3, 2027." }) });
    expect(o.eligibility).toContain("curious about mathematics");
    expect(o.compensation).toBe("");
    expect(o.events.map((e: any) => [e.type, e.date, e.confirmed])).toEqual([["deadline", "2027-02-20", false]]);
  });
  test("an outage or a refusal falls back to the built-in rules", async () => {
    for (const extract of [async () => { throw new Error("overloaded"); }, async () => null]) {
      const o = await read({ extract });
      expect(o.extraction).toBe("done"); expect(o.title).toContain("Harbor Summer Scholars");
    }
  });
});

test("a Google Sheet is read with links, checkboxes, and real dates, using read-only access", async () => {
  const { ctx, api } = await setup(), asked: string[] = [];
  const cell = (formattedValue: string, x = {}) => ({ formattedValue, ...x });
  ctx.googleFetch = (async (u: string) => {
    asked.push(u);
    const j = (x: unknown) => new Response(JSON.stringify(x));
    if (u.includes("/token")) return j({ access_token: "at", refresh_token: "rt", scope: "https://www.googleapis.com/auth/spreadsheets.readonly" });
    if (u.includes("sheets.googleapis.com")) return j({ properties: { title: "Tracker" }, sheets: [{ properties: { title: "Main" }, data: [{ rowData: [
      { values: ["Name", "Company", "Applied", "Deadline"].map((x) => cell(x)) },
      { values: [cell("Robotics Intern", { hyperlink: "https://example.com/robotics" }), cell("Pelican"), cell("TRUE", { effectiveValue: { boolValue: true } }), cell("Feb 1", { effectiveValue: { numberValue: 46419 }, effectiveFormat: { numberFormat: { type: "DATE" } } })] },
    ] }] }] });
    return j({});
  }) as any;
  const url = new URL(startConnect(ctx, "sheets"));
  expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/spreadsheets.readonly");
  await finishConnect(ctx, url.searchParams.get("state")!, "code");
  const imp = await api.post("/api/import/sheet", { url: "https://docs.google.com/spreadsheets/d/abc123/edit#gid=0" });
  const [row] = await api.post(`/api/import/${imp.id}/preview`, { mappings: imp.mappings });
  expect(row).toMatchObject({ title: "Robotics Intern", organization: "Pelican", status: "applied" });
  expect(row.dates).toEqual([expect.objectContaining({ type: "deadline", date: "2027-02-01" })]);
  await api.post(`/api/import/${imp.id}/commit`, { mappings: imp.mappings, choices: {} });
  expect(one(ctx.db, "SELECT url FROM opportunities")!.url).toBe("https://example.com/robotics");
  await expect(api.post("/api/import/sheet", { url: "https://example.com/not-a-sheet" })).rejects.toThrow(/Google Sheets link/);
});

test("web search adds results when a key is set, and explains itself when one isn't", async () => {
  const { ctx } = await setup();
  insert(ctx.db, "sources", { id: "s", kind: "search", label: "My search", config: JSON.stringify({ query: "math program" }), created_at: "2027-01-01" });
  expect((await runDiscovery(ctx)).failed).toEqual(["My search"]);
  expect(one(ctx.db, "SELECT last_error FROM sources")!.last_error).toMatch(/BRAVE_API_KEY/);
  ctx.config.braveKey = "k"; const sent: { url: string; headers?: Record<string, string> }[] = [];
  ctx.fetch = async (url, o) => { sent.push({ url, headers: o?.headers }); return { url, status: 200, type: "application/json", body: JSON.stringify({ web: { results: [{ title: "Summer 2027 <strong>Math</strong> Program", url: "https://math.example.edu/summer", description: "Open to undergraduates.", profile: { name: "Example College" } }] } }) }; };
  expect((await runDiscovery(ctx)).added).toBe(1);
  const [search, ...others] = sent;
  expect(new URL(search!.url).host).toBe("api.search.brave.com"); expect(search!.headers).toEqual({ "x-subscription-token": "k" });
  expect(others.every((r) => !r.headers)).toBe(true); // the key never goes to the pages it finds
  expect(all(ctx.db, "SELECT title, organization, season FROM discoveries")).toEqual([{ title: "Summer 2027 Math Program", organization: "Example College", season: "Summer 2027" }]);
});
