// Dates on your phone: the file a calendar app opens, and the link that fills in Google Calendar.
import { DateTime } from "luxon";
import { describe, expect, test } from "vitest";
import { createOpp, saveEvent, saveTask, setStatus, updateOpp, type OppInput } from "../server/opps.ts";
import { googleLink, type CalendarDate } from "../shared/calendar.ts";
import { moment, stamp } from "../shared/dates.ts";
import { client, makeCtx } from "./helpers.ts";

async function setup() {
  const m = makeCtx(), api = await client(m.ctx); // January 11, 2027, 10 a.m. in New York
  const add = (x: OppInput = {}) => createOpp(m.ctx, { title: "Software Intern", organization: "Lakemont", type: "role", status: "interested", url: "https://example.org/jobs/1", ...x });
  const date = (id: string, type: string, day: string, more: object = {}) => saveEvent(m.ctx, id, { type, date: day, confirmed: true, ...more });
  const raw = async (id?: string) => (await api.call("GET", `/api/export/calendar.ics${id ? `?id=${id}` : ""}`));
  /** Reads the file back the way a calendar app does: unfolds the lines, then splits it into events. */
  const read = async (id?: string) => {
    const r = await raw(id); expect(r.status).toBe(200); const text = r.json as string;
    return [...text.replace(/\r\n[ \t]/g, "").matchAll(/^BEGIN:VEVENT\r\n([\s\S]*?)^END:VEVENT\r$/gm)].map(([, e]) => {
      const own = e!.replace(/^BEGIN:VALARM\r\n[\s\S]*?^END:VALARM\r\n/gm, ""), get = (k: string) => new RegExp(`^${k}(?:;[^:]*)?:(.*)$`, "m").exec(own)?.[1]!.replace(/\r$/, "").replace(/\\n/g, "\n").replace(/\\([,;\\])/g, "$1");
      return { uid: get("UID")!, title: get("SUMMARY"), zone: /^DTSTART;TZID=([^:]+):/m.exec(own)?.[1], start: get("DTSTART"), end: get("DTEND"), about: get("DESCRIPTION"), status: get("STATUS"), seq: Number(get("SEQUENCE")), alerts: [...e!.matchAll(/^TRIGGER:(.*?)\r?$/gm)].map((x) => x[1]), raw: e! };
    });
  };
  return { ...m, api, add, date, raw, read };
}

describe("the file", () => {
  test("a deadline is an all-day event with the posting, and alerts three days and one day before", async () => {
    const { add, date, read, raw } = await setup(), id = add(), e = date(id, "deadline", "2027-01-20", { note: "Two essays" });
    expect(await read(e)).toMatchObject([{ uid: `${e}@shortlist`, title: "Deadline: Software Intern, Lakemont", start: "20270120", end: "20270121", about: "Two essays\nhttps://example.org/jobs/1", status: "CONFIRMED", alerts: ["-P2DT15H", "-PT15H"] }]);
    const r = await raw(e); expect(r.headers.get("content-type")).toBe("text/calendar; charset=utf-8"); expect(r.headers.get("content-disposition")).toBe('attachment; filename="shortlist-calendar-2027-01-11.ics"');
    const text = r.json as string; expect(text).toMatch(/^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:/); expect(text).toMatch(/END:VCALENDAR\r\n$/); expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); expect(text).toContain("DTSTART;VALUE=DATE:20270120\r\n");
  });
  test("an interview is at its time wherever the phone is, with alerts a day and an hour before", async () => {
    const { add, date, read } = await setup(), id = add({ status: "interview" }), here = date(id, "interview", "2027-01-15", { time: "14:30" }), there = date(id, "meeting", "2027-07-15", { time: "09:00", timezone: "America/Los_Angeles" });
    expect(await read(here)).toMatchObject([{ title: "Interview: Software Intern, Lakemont", start: "20270115T143000", end: "20270115T153000", zone: "America/New_York", alerts: ["-P1D", "-PT1H"] }]);
    expect(await read(there)).toMatchObject([{ title: "Meeting: Software Intern, Lakemont", start: "20270715T090000", end: "20270715T093000", zone: "America/Los_Angeles" }]);
  });
  test("the file explains its time zones, for an app that doesn't know them by name", async () => {
    const { add, date, raw, read } = await setup(), want = new Map<string, number>(), zones = ["America/New_York", "America/Los_Angeles", "Europe/London", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney", "America/St_Johns", "UTC"];
    for (const timezone of zones) { const id = add({ title: `${timezone} Intern`, status: "interview" }); for (const day of ["2027-01-15", "2027-03-13", "2027-03-14", "2027-03-15", "2027-03-28", "2027-04-04", "2027-07-01", "2027-10-03", "2027-10-31", "2027-11-06", "2027-11-07", "2027-11-08", "2028-07-01"]) want.set(`${date(id, "interview", day, { time: "09:00", timezone })}@shortlist`, moment(day, "09:00", timezone)); }
    const text = ((await raw()).json as string).replace(/\r\n /g, ""), utc = (local: string) => Date.parse(local.replace(/^(....)(..)(..)T(..)(..)(..)$/, "$1-$2-$3T$4:$5:$6Z")), minutes = (x: string) => (x[0] === "-" ? -1 : 1) * (+x.slice(1, 3) * 60 + +x.slice(3));
    const rules = new Map([...text.matchAll(/^BEGIN:VTIMEZONE\r\nTZID:(.*)\r\n([\s\S]*?)^END:VTIMEZONE\r$/gm)].map(([, zone, body]) => [zone!, [...body!.matchAll(/^BEGIN:(STANDARD|DAYLIGHT)\r\nDTSTART:(\w+)\r\nTZOFFSETFROM:([-+]\d{4})\r\nTZOFFSETTO:([-+]\d{4})\r\nEND:\1\r$/gm)].map((x) => ({ from: utc(x[2]!), to: minutes(x[4]!) }))]));
    expect([...rules.keys()].sort()).toEqual([...zones].sort()); expect(text.indexOf("BEGIN:VEVENT")).toBeGreaterThan(text.lastIndexOf("END:VTIMEZONE"));
    const moments = (at: string, zone: string) => utc(at) - rules.get(zone)!.filter((r) => r.from <= utc(at)).sort((a, b) => a.from - b.from).at(-1)!.to * 60_000, events = await read(); expect(events).toHaveLength(want.size);
    for (const e of events) { expect(`${e.zone} ${e.start} ${new Date(moments(e.start!, e.zone!)).toISOString()}`).toBe(`${e.zone} ${e.start} ${new Date(want.get(e.uid)!).toISOString()}`); expect(moments(e.end!, e.zone!) - moments(e.start!, e.zone!)).toBe(3_600_000); }
    expect(await read(date(add(), "deadline", "2027-02-01"))).toMatchObject([{ zone: undefined }]); expect(((await raw([...want.keys()][0]!.split("@")[0])).json as string).match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
  });
  test("a time zone that isn't a real one is refused, so it can't spoil the file", async () => {
    const { add, date, read, raw } = await setup(), id = add({ status: "interview" }), at = (timezone?: string) => date(id, "interview", "2027-01-16", { time: "10:00", timezone });
    expect(() => at("Mars/Olympus")).toThrow("That time zone isn't recognized."); expect((await raw()).status).toBe(404);
    expect(await read(at())).toMatchObject([{ zone: "America/New_York", start: "20270116T100000", end: "20270116T110000", alerts: ["-P1D", "-PT1H"] }]);
  });
  test("moving an interview keeps the time zone it was set in, even after you change yours", async () => {
    const { add, date, read, api } = await setup(), id = add({ status: "interview" }), e = date(id, "interview", "2027-01-15", { time: "09:00" }), move = (more: object) => api.post(`/api/opportunities/${id}/events`, { id: e, precision: "day", confirmed: true, ...more });
    await api.patch("/api/settings", { timezone: "America/Los_Angeles" }); await move({ date: "2027-01-16", time: "10:00" }); expect(await read(e)).toMatchObject([{ zone: "America/New_York", start: "20270116T100000" }]);
    await move({ date: "2027-01-16", time: null }); await move({ date: "2027-01-16", time: "10:00" }); expect(await read(e)).toMatchObject([{ zone: "America/Los_Angeles", start: "20270116T100000" }]); // a new time is in the zone you're in now
    await move({ time: "10:00", timezone: "America/Chicago" }); expect(await read(e)).toMatchObject([{ zone: "America/Chicago" }]);
  });
  test("a date nobody confirmed says so", async () => {
    const { add, date, read } = await setup(), id = add(), e = date(id, "deadline", "2027-01-20", { confirmed: false });
    expect(await read(e)).toMatchObject([{ title: "Deadline: Software Intern, Lakemont (not confirmed)", status: "TENTATIVE", about: "This date isn't confirmed. Check the posting.\nhttps://example.org/jobs/1" }]);
    expect(await read(date(id, "target", "2027-01-19", { confirmed: false }))).toMatchObject([{ title: "Personal target: Software Intern, Lakemont", status: "CONFIRMED", about: "https://example.org/jobs/1" }]); // your own plan
  });
  test("alerts that would already be past are left out, and other dates ring that morning", async () => {
    const { add, date, read } = await setup(), id = add(), near = date(id, "deadline", "2027-01-13"), tomorrow = date(id, "recommendation", "2027-01-12"), open = date(id, "opening", "2027-02-01"), today = date(id, "target", "2027-01-11");
    expect((await read(near))[0]!.alerts).toEqual(["-PT15H"]); expect((await read(tomorrow))[0]!.alerts).toEqual([]); expect((await read(open))[0]!.alerts).toEqual(["PT9H"]); expect((await read(today))[0]!.alerts).toEqual([]);
  });
  test("adding it again after a change updates the same event, and without one it's the same", async () => {
    const { add, date, read, clock, ctx } = await setup(), id = add(), e = date(id, "deadline", "2027-01-20"), [a] = await read(e); clock.now = new Date("2027-01-11T16:00:00Z"); const [b] = await read(e); expect([b!.uid, b!.seq]).toEqual([a!.uid, a!.seq]);
    saveEvent(ctx, id, { id: e, date: "2027-01-25" }); const [c] = await read(e); expect(c!.uid).toBe(a!.uid); expect(c!.start).toBe("20270125"); expect(c!.seq).toBeGreaterThan(a!.seq); expect(c!.seq).toBeLessThan(2 ** 31);
  });
  test("long names, commas, line breaks and accents survive, in lines short enough for every app", async () => {
    const { add, date, raw, read } = await setup(), title = "Été Research Scholars; Methods, Models \\ Machines ".repeat(4).trim(), id = add({ title, organization: "Zoë & Søren 研究所" }), e = date(id, "deadline", "2027-01-20", { note: `Bring: transcript, résumé ${"研究".repeat(60)}` });
    const [x] = await read(e); expect(x!.title).toBe(`Deadline: ${title}, Zoë & Søren 研究所`); expect(x!.about).toContain("Bring: transcript, résumé");
    const text = (await raw(e)).json as string, whole = text.replace(/\r\n /g, ""); expect(whole).toContain(`SUMMARY:Deadline: ${"Été Research Scholars\\; Methods\\, Models \\\\ Machines ".repeat(4).trim()}\\, Zoë & Søren 研究所\r\n`); expect(whole).toContain(`${"研究".repeat(60)}\\nhttps:`);
    for (const line of text.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75); expect(text).not.toContain("\ufffd");
  });
  test("a note can't add lines of its own to the file", async () => {
    const { add, date, read, raw } = await setup(), id = add({ title: "Intern\r\nEND:VEVENT\r\nBEGIN:VEVENT" }), e = date(id, "deadline", "2027-01-20", { note: "x\nATTACH:https://evil.example/" });
    expect(await read(e)).toMatchObject([{ title: "Deadline: Intern END:VEVENT BEGIN:VEVENT, Lakemont" }]); expect((await raw(e)).json).not.toMatch(/^(ATTACH|END:VEVENT\r\nBEGIN)/m);
  });
});

describe("which dates", () => {
  test("everything still ahead goes in at once, once each, and nothing else does", async () => {
    const { ctx, add, date, read, api } = await setup(), id = add(), sent = add({ title: "Data Intern" }), gone = add({ title: "Web Intern" }), over = add({ title: "Ops Intern", status: "rejected" });
    const keep = [date(id, "deadline", "2027-01-20"), date(id, "recommendation", "2027-01-18"), date(sent, "interview", "2027-02-02", { time: "11:00" }), date(id, "deadline", "2028-01-20")], task = saveTask(ctx, id, { title: "Ask Professor Ito", due: "2027-01-16" });
    date(id, "deadline", "2027-01-05"); date(id, "opening", "2027-03-01", { precision: "month" }); const done = date(id, "target", "2027-01-19"); saveEvent(ctx, id, { id: done, done: true }); const unneeded = date(sent, "deadline", "2027-02-10"); setStatus(ctx, sent, "applied", { appliedOn: "2027-01-10" });
    const removed = date(gone, "deadline", "2027-01-21"); await api.post("/api/bulk", { ids: [gone], action: "archive" }); const closed = date(over, "interview", "2027-01-22");
    const all = await read(); expect(all.map((e) => e.uid)).toEqual([task, keep[1], keep[0], keep[2], keep[3]].map((x) => `${x}@shortlist`)); expect(all[0]).toMatchObject({ title: "Ask Professor Ito: Software Intern, Lakemont", about: "https://example.org/jobs/1", alerts: ["-PT15H"] });
    for (const x of [done, unneeded, removed, closed]) expect(all.map((e) => e.uid)).not.toContain(`${x}@shortlist`);
  });
  test("a day you marked as not needing a follow-up isn't sent, and one that's gone says so", async () => {
    const { add, api, read, raw } = await setup(), id = add({ status: "applied", appliedOn: "2026-12-21" }); await api.post(`/api/opportunities/${id}/nudge`, { action: "never" });
    const none = await raw(); expect([none.status, none.json.error]).toEqual([404, "There are no dates ahead to add."]); const missing = await raw("nope"); expect([missing.status, missing.json.error]).toEqual([404, "That date isn't coming up anymore."]);
    await api.post(`/api/opportunities/${id}/nudge`, { action: "later" }); expect(await read()).toMatchObject([{ title: "Follow up: Software Intern, Lakemont", start: "20270118", alerts: ["PT9H"] }]);
  });
  test("it needs a sign-in, like every export", async () => {
    const { ctx } = await setup(), { createApi } = await import("../server/api.ts"); expect((await createApi(ctx).request("http://localhost:4173/api/export/calendar.ics", { headers: { host: "localhost:4173" } })).status).toBe(401);
  });
  test("the lists on screen carry the posting's link, for Google", async () => {
    const { add, date, api, ctx } = await setup(), id = add(); updateOpp(ctx, id, { applyUrl: "https://example.org/apply/1" }); date(id, "deadline", "2027-01-20"); expect((await api.get("/api/home")).agenda[0].url).toBe("https://example.org/apply/1");
  });
});

describe("Google's link", () => {
  const base: CalendarDate = { id: "a", type: "deadline", label: "Two essays & a video", title: "Software Intern", organization: "Lakemont", date: "2027-01-31", time: null, timezone: null, confirmed: true, url: "https://example.org/jobs?id=1&x=2" };
  const ask = (e: Partial<CalendarDate>) => { const u = new URL(googleLink({ ...base, ...e })); return { at: u.origin + u.pathname, ...Object.fromEntries(u.searchParams) } as Record<string, string>; };
  test("an all-day date ends the next day, and everything is filled in", () => {
    expect(ask({})).toEqual({ at: "https://calendar.google.com/calendar/render", action: "TEMPLATE", text: "Deadline: Software Intern, Lakemont", dates: "20270131/20270201", details: "Two essays & a video\nhttps://example.org/jobs?id=1&x=2" });
  });
  test("a time is given as a moment, so the time zone can't be lost", () => { expect(ask({ type: "interview", time: "14:30", timezone: "America/Chicago" }).dates).toBe("20270131T203000Z/20270131T213000Z"); });
});

test("wall-clock times become the right moment in any time zone, on either side of a clock change", () => {
  for (const zone of ["America/New_York", "America/Los_Angeles", "Europe/London", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland", "UTC", "America/St_Johns"]) for (const day of ["2027-01-15", "2027-03-13", "2027-03-14", "2027-03-15", "2027-03-28", "2027-07-01", "2027-10-31", "2027-11-06", "2027-11-07", "2027-11-08"]) for (const time of ["00:00", "00:30", "04:15", "09:00", "17:00", "23:59"])
    expect(`${zone} ${day} ${time} ${stamp(day, time, zone)}`).toBe(`${zone} ${day} ${time} ${DateTime.fromISO(`${day}T${time}`, { zone }).toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`);
});
