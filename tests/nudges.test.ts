// Follow-up nudges: when an application has been quiet long enough to ask about it, and when to leave you alone.
import { describe, expect, test } from "vitest";
import { buildDigest } from "../server/digest.ts";
import { all, run } from "../server/db.ts";
import { listNotifications, runReminders } from "../server/notify.ts";
import { createOpp, loadItems, log, saveEvent, setStatus, type OppInput } from "../server/opps.ts";
import { getSettings } from "../server/settings.ts";
import { client, makeCtx } from "./helpers.ts";

const TODAY = "2027-01-11"; // a Monday, and "today" unless a test moves the clock
async function setup() {
  const m = makeCtx(), api = await client(m.ctx);
  const on = (day: string) => { m.clock.now = new Date(`${day}T15:00:00Z`); };
  const add = (x: OppInput = {}) => createOpp(m.ctx, { title: "Software Intern", organization: "Lakemont", type: "role", status: "applied", appliedOn: "2026-12-21", ...x });
  const next = (id: string) => loadItems(m.ctx, "id=?", [id])[0]!.next, why = (id: string) => next(id).nudge?.why ?? null;
  const bell = () => { runReminders(m.ctx); return listNotifications(m.ctx).items as { title: string; body: string; link: string; opportunityId: string | null }[]; };
  const answer = (id: string, action: string) => api.post(`/api/opportunities/${id}/nudge`, { action });
  return { ...m, api, on, add, next, why, bell, answer };
}

describe("when to ask", () => {
  test("three weeks without a reply brings a nudge that says why, and not a day sooner", async () => {
    const { add, next, api } = await setup(), quiet = add(), early = add({ title: "Data Intern", organization: "Northwind", appliedOn: "2026-12-22" });
    expect(next(quiet)).toEqual({ text: "Follow up with Lakemont", taskId: null, eventId: null, nudge: { why: "No reply since you applied on Dec 21, 2026", since: "2026-12-21" } });
    expect(next(early)).toEqual({ text: "Wait for a reply", taskId: null, eventId: null });
    expect((await api.get("/api/home")).nextUp.map((i: any) => i.id)).toEqual([quiet]);
    expect((await api.get(`/api/opportunities/${quiet}`)).next.nudge.why).toBe("No reply since you applied on Dec 21, 2026");
  });
  test("programs get twice as long, and nothing counts before their deadline", async () => {
    const { add, why, on, ctx } = await setup(), plain = add({ type: "program", appliedOn: "2026-12-01" }), dated = add({ title: "Math REU", type: "program", appliedOn: "2026-12-01" });
    saveEvent(ctx, dated, { type: "deadline", date: "2027-02-01", confirmed: true });
    expect(why(plain)).toBeNull();
    on("2027-01-12"); expect(why(plain)).toBe("No reply since you applied on Dec 1, 2026"); expect(why(dated)).toBeNull();
    on("2027-03-14"); expect(why(dated)).toBeNull();
    on("2027-03-15"); expect(why(dated)).toBe("No news since the deadline, Feb 1");
  });
  test("a deadline that isn't confirmed says so, and one known only by month counts from its end", async () => {
    const { add, why, on, ctx } = await setup(), guess = add({ type: "program", appliedOn: "2026-12-01" }), month = add({ title: "Math REU", type: "program", appliedOn: "2026-12-01" });
    saveEvent(ctx, guess, { type: "deadline", date: "2027-02-01" }); saveEvent(ctx, month, { type: "deadline", date: "2027-02-01", precision: "month", confirmed: true });
    on("2027-03-15"); expect(why(guess)).toBe("No news since the deadline, Feb 1 (not confirmed)"); expect(why(month)).toBeNull();
    on("2027-04-11"); expect(why(month)).toBe("No news since the deadline in Feb 2027");
  });
  test("for a job, a deadline up to three months after you applied counts, and one further off or rolling doesn't", async () => {
    const { add, why, on, ctx } = await setup(), soon = add(), far = add({ title: "Data Intern" }), rolling = add({ title: "ML Intern", availability: "rolling" }), spring = add({ title: "Web Intern" }); saveEvent(ctx, spring, { type: "deadline", date: "2027-03-05", confirmed: true }); expect(why(spring)).toBeNull();
    for (const id of [soon, rolling]) saveEvent(ctx, id, { type: "deadline", date: "2027-01-08", confirmed: true });
    saveEvent(ctx, far, { type: "deadline", date: "2027-05-30", confirmed: true });
    expect([why(soon), why(far), why(rolling)]).toEqual([null, "No reply since you applied on Dec 21, 2026", "No reply since you applied on Dec 21, 2026"]);
    on("2027-01-29"); expect(why(soon)).toBe("No news since the deadline, Jan 8"); on("2027-03-26"); expect(why(spring)).toBe("No news since the deadline, Mar 5");
  });
  test("someone you emailed gets about half as long", async () => {
    const { add, next, on, ctx } = await setup(); on("2026-12-28");
    const id = add({ title: "Graph learning group", organization: "Ashgrove", professor: "Professor Okafor", type: "outreach", status: "drafting", appliedOn: undefined }); setStatus(ctx, id, "contacted"); saveEvent(ctx, id, { type: "deadline", date: "2027-01-10", confirmed: true }); // their program's deadline says nothing about your email
    on("2027-01-10"); expect(next(id).text).toBe("Wait for a reply from Professor Okafor");
    on("2027-01-11"); expect(next(id)).toMatchObject({ text: "Follow up with Professor Okafor", nudge: { why: "No reply since you wrote on Dec 28, 2026" } });
  });
  test("without a date, it counts from the day you logged it and says that", async () => {
    const { add, why, on } = await setup(); on("2026-12-21"); const id = add({ appliedOn: undefined, appliedUnknown: true });
    on("2027-01-10"); expect(why(id)).toBeNull();
    on("2027-01-11"); expect(why(id)).toBe("No reply since you logged it on Dec 21, 2026");
  });
  test("anything you hear starts the wait again", async () => {
    const { add, why, on, api, ctx } = await setup(), note = add(), round = add({ title: "Data Intern" }), moved = add({ title: "ML Intern" });
    on("2027-01-05"); await api.post(`/api/opportunities/${note}/log`, { text: "Recruiter says two more weeks" }); setStatus(ctx, moved, "awaiting");
    const talk = saveEvent(ctx, round, { type: "interview", date: "2027-01-04", confirmed: true }); saveEvent(ctx, round, { id: talk, done: true });
    on("2027-01-24"); expect([why(note), why(moved)]).toEqual([null, null]);
    on("2027-01-26"); expect([why(note), why(round), why(moved)]).toEqual(["No news since your note on Jan 5", "No news since the interview on Jan 4", "Awaiting a decision since Jan 5"]);
  });
  test("sending something they asked for restarts it too, but not the steps you took to apply", async () => {
    const { add, why, on, api, ctx } = await setup(); on("2026-12-15"); const asked = add({ status: "applying", appliedOn: undefined }), p = `/api/opportunities/${asked}/tasks`, task = async (b: object) => (await api.post(p, b), (await api.get(`/api/opportunities/${asked}`)).tasks.at(-1).id);
    const prep = await task({ title: "Tailor resume" }); on("2026-12-21"); setStatus(ctx, asked, "applied", { appliedOn: "2026-12-21" }); on("2027-01-04"); await api.post(p, { id: prep, done: true }); on("2027-01-11"); expect(why(asked)).toBe("No reply since you applied on Dec 21, 2026");
    on("2027-01-05"); await api.post(p, { title: "Send the transcript" }); const sent = (await api.get(`/api/opportunities/${asked}`)).tasks.find((t: any) => t.title === "Send the transcript").id; on("2027-01-06"); await api.post(p, { id: sent, done: true });
    on("2027-01-26"); expect(why(asked)).toBeNull(); on("2027-01-27"); expect(why(asked)).toBe("No news since you finished a task on Jan 6");
  });
  test("a decision date they gave you decides when to ask", async () => {
    const { add, why, on, ctx } = await setup(), id = add(); saveEvent(ctx, id, { type: "decision", date: "2027-01-20", confirmed: true });
    on("2027-01-26"); expect(why(id)).toBeNull();
    on("2027-01-27"); expect(why(id)).toBe("The decision was expected Jan 20");
  });
  test("a late decision is worth asking about even with a later event on the calendar", async () => {
    const { add, why, next, on, ctx } = await setup(), id = add(); saveEvent(ctx, id, { type: "decision", date: "2027-01-18" }); saveEvent(ctx, id, { type: "meeting", date: "2027-02-25", confirmed: true });
    on("2027-01-24"); expect(why(id)).toBeNull(); on("2027-01-25"); expect(why(id)).toBe("The decision was expected Jan 18"); on("2027-02-19"); expect(next(id).text).toBe("Prepare for the meeting");
  });
  test("the evening counts as the same day, not the next one", async () => {
    const { add, why, clock, ctx } = await setup(); clock.now = new Date("2026-12-29T03:30:00Z"); // still Dec 28 in New York
    const id = add({ type: "outreach", status: "contacted", appliedOn: undefined }); clock.now = new Date("2027-01-11T15:00:00Z");
    expect(why(id)).toBe("No reply since you wrote on Dec 28, 2026"); expect(getSettings(ctx.db).timezone).toBe("America/New_York");
  });
});

describe("when to stay quiet", () => {
  test("a plan you already have comes first", async () => {
    const { add, why, next, ctx, api } = await setup(), later = add(), task = add({ title: "Data Intern" }), round = add({ title: "ML Intern" });
    saveEvent(ctx, later, { type: "follow_up", date: "2027-02-01", confirmed: true }); saveEvent(ctx, round, { type: "interview", date: "2027-02-20", confirmed: true }); await api.post(`/api/opportunities/${task}/tasks`, { title: "Send the transcript" });
    expect([why(later), why(task), why(round)]).toEqual([null, null, null]); expect(next(task).text).toBe("Send the transcript");
  });
  test("nothing for things you've finished, deleted, marked low, or whose season is over", async () => {
    const { add, why, next, api } = await setup(), rejected = add({ status: "rejected" }), low = add({ title: "Data Intern", priority: "low" }), over = add({ title: "ML Intern", season: "Fall 2026" }), gone = add({ title: "Web Intern" }), snoozed = add({ title: "Ops Intern" });
    await api.post("/api/bulk", { ids: [gone], action: "archive" }); await api.post("/api/bulk", { ids: [snoozed], action: "snooze", until: "2027-02-01" });
    expect([why(rejected), why(low), why(over)]).toEqual([null, null, null]); expect(next(rejected).text).toBe("Rejected"); expect((await api.get("/api/home")).nextUp).toEqual([]);
  });
  test("after two months more, it stops asking", async () => {
    const { add, why, on } = await setup(), id = add();
    on("2027-03-08"); expect(why(id)).toBeTruthy(); on("2027-03-09"); expect(why(id)).toBeNull();
  });
  test("you choose how long to wait, or turn it off", async () => {
    const { add, why, api, ctx } = await setup(), three = add(), two = add({ title: "Data Intern", appliedOn: "2026-12-28" }); expect(getSettings(ctx.db).followUpWeeks).toBe(3); expect([!!why(three), !!why(two)]).toEqual([true, false]);
    expect((await api.patch("/api/settings", { followUpWeeks: 2 })).settings.followUpWeeks).toBe(2); expect([!!why(three), !!why(two)]).toEqual([true, true]);
    await api.patch("/api/settings", { followUpWeeks: 0 }); expect([why(three), why(two)]).toEqual([null, null]);
    expect((await api.patch("/api/settings", { followUpWeeks: 500 })).settings.followUpWeeks).toBe(12); expect((await api.patch("/api/settings", { followUpWeeks: "x" })).settings.followUpWeeks).toBe(0);
  });
});

describe("answering", () => {
  test("I followed up starts the wait again, twice at most", async () => {
    const { add, why, on, answer, api, ctx } = await setup(), id = add();
    await answer(id, "done"); expect(why(id)).toBeNull(); expect((await api.get(`/api/opportunities/${id}`)).history[0].text).toBe("Followed up");
    on("2027-01-31"); expect(why(id)).toBeNull(); on("2027-02-01"); expect(why(id)).toBe("No reply since you followed up on Jan 11");
    await answer(id, "done"); on("2027-02-22"); expect(why(id)).toBeNull();
    log(ctx, id, "contact", "They're still deciding"); on("2027-03-15"); expect(why(id)).toBe("No news since your note on Feb 22"); // real news earns another
  });
  test("remind me in a week sets a date, and that day it's on Home", async () => {
    const { add, next, on, answer, api } = await setup(), id = add(); await answer(id, "later");
    expect(next(id)).toEqual({ text: "Wait for a reply", taskId: null, eventId: null }); on("2027-01-18"); const [i] = (await api.get("/api/home")).nextUp; expect(i).toMatchObject({ id, next: { text: "Follow up with Lakemont" } }); expect(i.next.eventId).toBeTruthy(); expect(i.next.nudge).toBeUndefined();
  });
  test("not needed is remembered until you hear something, stays off the calendar, and can be undone", async () => {
    const { add, why, on, answer, api, ctx } = await setup(), id = add(), undone = add({ title: "Data Intern" });
    const { undoId } = await answer(undone, "never"); expect(why(undone)).toBeNull(); await api.post(`/api/undo/${undoId}`); expect(why(undone)).toBeTruthy();
    await answer(id, "never"); expect(why(id)).toBeNull(); expect((await api.get(`/api/calendar?from=2027-01-01&to=2027-02-28`)).items.filter((e: any) => e.opportunityId === id)).toEqual([]);
    saveEvent(ctx, id, { type: "decision", date: "2027-01-20", confirmed: true }); on("2027-01-28"); expect(why(id)).toBeNull(); // a date passing isn't news
    await api.post(`/api/opportunities/${id}/log`, { text: "They wrote back" }); on("2027-02-18"); expect(why(id)).toBe("No news since your note on Jan 28");
  });
  test("the dates spreadsheet lists follow-ups you made, not the ones you didn't need", async () => {
    const { add, answer, api } = await setup(), rows = async () => String((await api.call("GET", "/api/export/calendar.csv")).json).split("\n").filter((l) => /follow/i.test(l)); await answer(add(), "never"); expect(await rows()).toEqual([]); await answer(add({ title: "Data Intern" }), "done"); expect(await rows()).toHaveLength(1);
  });
  test("unticking it brings back a follow-up that's due", async () => {
    const { add, next, answer, api } = await setup(), id = add(), p = `/api/opportunities/${id}`; await answer(id, "never"); const [e] = (await api.get(p)).events; expect(e).toMatchObject({ type: "follow_up", note: "Not needed", date: TODAY });
    await api.post(`${p}/events`, { id: e.id, done: false }); expect(next(id)).toEqual({ text: "Follow up with Lakemont", taskId: null, eventId: e.id }); expect((await api.get(p)).events[0].note).toBe("");
    await api.post(`${p}/events`, { id: e.id, done: true }); expect(next(id).nudge).toBeUndefined(); expect((await api.get(`/api/calendar?from=2027-01-01&to=2027-02-28`)).items).toHaveLength(1); // now it's one you really did
  });
  test("following up anyway, after saying there was no need, starts the usual wait", async () => {
    const { add, why, on, answer, ctx } = await setup(), id = add(); await answer(id, "never"); on("2027-01-20"); saveEvent(ctx, id, { type: "follow_up", date: "2027-01-20", done: true });
    on("2027-02-09"); expect(why(id)).toBeNull(); on("2027-02-10"); expect(why(id)).toBe("No reply since you followed up on Jan 20");
  });
  test("an answer that isn't one of the choices is refused, and so is a record that's gone", async () => {
    const { add, api } = await setup(), id = add();
    expect((await api.call("POST", `/api/opportunities/${id}/nudge`, { action: "email them" })).status).toBe(400); expect((await api.call("POST", "/api/opportunities/none/nudge", { action: "done" })).status).toBe(404);
  });
});

describe("where it shows", () => {
  test("Home keeps urgent dates first and shows three nudges at most", async () => {
    const { add, api, ctx } = await setup(); for (let i = 0; i < 6; i++) add({ title: `Quiet ${i}`, organization: `Org ${i}` });
    const due = add({ title: "Essay", status: "applying", appliedOn: undefined }); saveEvent(ctx, due, { type: "deadline", date: "2027-01-13", confirmed: true });
    const { nextUp } = await api.get("/api/home"); expect(nextUp[0].id).toBe(due); expect(nextUp.filter((i: any) => i.next.nudge)).toHaveLength(3); expect(nextUp).toHaveLength(4);
  });
  test("one always shows on Home, however many dates are more urgent", async () => {
    const { add, api, ctx, answer } = await setup(), quiet = [add({ priority: "starred" }), add({ title: "Data Intern", organization: "Northwind" })];
    for (let i = 0; i < 7; i++) saveEvent(ctx, add({ title: `Essay ${i}`, organization: `Org ${i}`, status: "applying", appliedOn: undefined }), { type: "deadline", date: "2027-01-12", confirmed: true });
    const nudges = async () => { const { nextUp } = await api.get("/api/home"); expect(nextUp).toHaveLength(5); return nextUp.filter((i: any) => i.next.nudge).map((i: any) => i.id); };
    expect(await nudges()).toEqual([quiet[0]]); await answer(quiet[0]!, "done"); expect(await nudges()).toEqual([quiet[1]]); await answer(quiet[1]!, "never"); expect(await nudges()).toEqual([]);
  });
  test("the bell rings once for each, however often it runs, and clears when you act", async () => {
    const { add, bell, answer } = await setup(), id = add(); bell();
    expect(bell()).toMatchObject([{ title: "Software Intern", body: "Follow up with Lakemont. No reply since you applied on Dec 21, 2026", opportunityId: id }]);
    await answer(id, "done"); expect(bell()).toEqual([]);
  });
  test("a batch that comes due together rings once, and clears only when all of them are dealt with", async () => {
    const { add, bell, answer, ctx } = await setup(), ids = ["Acorn", "Birch", "Cedar", "Dogwood"].map((o) => add({ organization: o, title: `${o} Intern` })); bell();
    expect(bell()).toMatchObject([{ title: "4 applications have gone quiet", body: "Acorn, Birch, Cedar and 1 more. A short follow-up might help.", link: "/applications", opportunityId: null }]);
    for (const id of ids.slice(0, 3)) await answer(id, "done"); expect(bell()).toHaveLength(1); await answer(ids[3]!, "never"); expect(bell()).toEqual([]);
    expect(all(ctx.db, "SELECT id FROM notifications WHERE dismissed_at IS NULL")).toEqual([]);
  });
  test("it rings even with every other reminder off, and not at all once nudges are off", async () => {
    const { add, bell, api } = await setup(); add(); await api.patch("/api/settings", { reminderDays: [] }); expect(bell()).toHaveLength(1); await api.patch("/api/settings", { followUpWeeks: 0 }); expect(bell()).toEqual([]);
  });
  test("a follow-up you set still rings if Shortlist was closed that day, once", async () => {
    const { add, bell, on, ctx } = await setup(), id = add({ appliedOn: "2027-01-08" }); saveEvent(ctx, id, { type: "follow_up", date: "2027-01-15", confirmed: true });
    on("2027-01-19"); bell(); expect(bell()).toMatchObject([{ title: "Software Intern", body: "You planned to follow up on Jan 15" }]);
    run(ctx.db, "UPDATE notifications SET dismissed_at='2027-01-19'"); on("2027-01-20"); expect(bell()).toEqual([]);
    const old = add({ title: "Data Intern", appliedOn: "2026-12-30" }); saveEvent(ctx, old, { type: "follow_up", date: "2027-01-02", confirmed: true }); expect(bell()).toEqual([]); // weeks ago is too late to ring
  });
  test("the weekly email gives the reason too", async () => {
    const { add, ctx } = await setup(); add(); expect(buildDigest(ctx).text).toContain("- Follow up with Lakemont\n  Software Intern. No reply since you applied on Dec 21, 2026\n");
  });
});
test("the tests run on the day they say", async () => { const { api } = await setup(); expect((await api.get("/api/home")).today).toBe(TODAY); });
