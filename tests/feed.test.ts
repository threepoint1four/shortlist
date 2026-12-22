import { describe, expect, test } from "vitest";
import { makeCtx } from "./helpers.ts";
import { DEFAULT_SOURCES, runDiscovery, seedSources } from "../server/discovery.ts";
import { all, one } from "../server/db.ts";
import { excerpt } from "../server/excerpt.ts";
import { collect, type Feed } from "../server/feed.ts";
import { checkEligibility } from "../server/text.ts";
import { DEFAULTS } from "../server/settings.ts";

const SIMPLIFY = "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json", RAMP = "https://api.ashbyhq.com/posting-api/job-board/ramp";
const LIMITS = { boards: 50, pages: 5, slow: 1, minutes: 1 };
const FILLER = "Our team ships software that thousands of companies rely on every single day, and we care about craft. ".repeat(20);
const POSTING = `About the role\n\nYou will build tools with Python and PyTorch.\n\n${FILLER}\n\nWe raised $300M in funding last year.\nYou must graduate between December 2028 and June 2030.\nThe pay is $55 per hour.\nQuestions? Write to jane.doe@example.com.\nWe are an equal opportunity employer regardless of citizenship.`;
function setup() {
  const m = makeCtx();
  m.pages.set(SIMPLIFY, JSON.stringify([
    { id: "s1", active: true, title: "Software Engineer Intern", company_name: "Ramp", url: "https://jobs.ashbyhq.com/ramp/11111111-1111-1111-1111-111111111111", category: "Software", terms: ["Summer 2027"], locations: ["New York, NY"], date_posted: 1767225600 },
    { id: "s2", active: true, title: "Data Intern", company_name: "Lakemont", url: "https://boards.greenhouse.io/lakemont/jobs/22", category: "Data", terms: ["Summer 2027"], locations: [], date_posted: 1767225600 },
    { id: "s3", active: true, title: "Old Intern", company_name: "Lakemont", url: "https://example.org/old", category: "Software", terms: ["Summer 2025"], locations: [], date_posted: 1700000000 }]));
  m.pages.set(RAMP, JSON.stringify({ jobs: [{ id: "11111111-1111-1111-1111-111111111111", title: "Software Engineer Intern", location: "New York", jobUrl: "https://jobs.ashbyhq.com/ramp/11111111-1111-1111-1111-111111111111", descriptionPlain: POSTING, publishedAt: "2027-01-05" }] }));
  m.pages.set("https://boards-api.greenhouse.io/v1/boards/lakemont/jobs/22", JSON.stringify({ title: "Data Intern", content: "<p>Open to all class years.</p>", company_name: "Lakemont", absolute_url: "https://boards.greenhouse.io/lakemont/jobs/22" }));
  return m;
}
const from = (f: Feed, kind: string, board = "") => f.sources.find((s) => s.kind === kind && (s.config.board ?? "") === board)!;

describe("the public listings file", () => {
  test("carries short excerpts that lead to the same decision as the whole posting", () => {
    const x = excerpt(POSTING), p = { ...DEFAULTS.profile, year: "first-year" as const, graduation: "2030-05" };
    expect(x.length).toBeLessThan(700); expect(x).toContain("graduate between December 2028 and June 2030"); expect(x).toContain("$55 per hour"); expect(x).toContain("Python");
    expect(x).not.toContain("jane.doe"); expect(x).not.toContain("$300M"); expect(x).not.toContain("equal opportunity");
    expect(checkEligibility(`Intern. ${x}`, [], p).state).toBe(checkEligibility(`Intern. ${POSTING}`, [], p).state);
  });
  test("reads each posting once, keeps ids steady, and drops finished seasons", async () => {
    const { ctx, pages, clock } = setup(), first = await collect(ctx, null, LIMITS), s = from(first, "simplify");
    expect(s.items.map((i) => i.title)).toEqual(["Software Engineer Intern", "Data Intern"]); expect(s.items[0]).toMatchObject({ season: "Summer 2027", compensation: "$55 per hour" }); expect(s.items[1]!.description).toContain("Open to all class years");
    pages.delete("https://boards-api.greenhouse.io/v1/boards/lakemont/jobs/22"); clock.now = new Date("2027-01-12T12:00:00Z");
    const again = await collect(ctx, first, LIMITS); expect(from(again, "simplify").items).toEqual(s.items); expect(from(again, "ashby", "ramp").items).toEqual(from(first, "ashby", "ramp").items);
  });
  test("a source that fails keeps yesterday's listings and says so, and a total failure publishes nothing", async () => {
    const { ctx, pages } = setup(), first = await collect(ctx, null, LIMITS); pages.delete(SIMPLIFY);
    const s = from(await collect(ctx, first, LIMITS), "simplify"); expect(s.items).toHaveLength(2); expect(s.error).toBe("The site couldn't be reached."); expect(s.checkedAt).toBe(from(first, "simplify").checkedAt);
    pages.clear(); await expect(collect(ctx, first, LIMITS)).rejects.toThrow("left alone");
  });
  test("covers every built-in source and holds nothing about you", async () => {
    const { ctx } = setup(), f = await collect(ctx, null, LIMITS); expect(f.sources.map((s) => s.label)).toEqual(DEFAULT_SOURCES.map((s) => s.label)); expect(Object.keys(f).sort()).toEqual(["builtAt", "sources", "v"]);
  });
  test("the browser version turns the file into the same finds, and picks up a posting read later", async () => {
    const { ctx } = setup(), web = makeCtx(), feed = await collect(ctx, null, { ...LIMITS, boards: 0 }), later = await collect(ctx, feed, LIMITS);
    web.ctx.db.exec("DELETE FROM sources"); seedSources(web.ctx); let now = feed;
    web.ctx.read = async (kind, c) => { const s = now.sources.find((x) => x.kind === kind && (x.config.board ?? "") === (c.board ?? ""))!; if (s.error) throw new Error(s.error); return { items: s.items, complete: s.complete, checkedAt: s.checkedAt! }; };
    await runDiscovery(web.ctx); expect(all(web.ctx.db, "SELECT title FROM discoveries ORDER BY title").map((r) => r.title)).toEqual(["Data Intern", "Software Engineer Intern"]);
    expect(one(web.ctx.db, "SELECT id FROM discoveries WHERE title='Data Intern'")!.id).toBe(from(feed, "simplify").items[1]!.id); expect(one(web.ctx.db, "SELECT audience FROM discoveries WHERE title='Data Intern'")!.audience).toBe("");
    now = later; await runDiscovery(web.ctx); expect(one(web.ctx.db, "SELECT audience, description FROM discoveries WHERE title='Data Intern'")).toMatchObject({ audience: "open" });
    expect(all(web.ctx.db, "SELECT id FROM discoveries")).toHaveLength(2);
  });
});
