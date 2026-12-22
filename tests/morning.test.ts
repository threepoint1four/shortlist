import { describe, expect, test } from "vitest";
import { plan } from "../scripts/plan.ts";
import { execute, runStatus } from "../server/scheduler.ts";
import { setRaw } from "../server/settings.ts";
import { makeCtx } from "./helpers.ts";

const LIVE = "a".repeat(40), NEWER = "b".repeat(40), at = (s: string) => new Date(`2026-12-${s}:00Z`);
const morning = (builtAt: string | undefined, now: string, commit: string | undefined = LIVE) => plan({ event: "schedule", sha: NEWER }, { builtAt: builtAt && `2026-12-${builtAt}:00.000Z`, commit }, at(now));

describe("the morning update on GitHub", () => {
  test("yesterday's listings are replaced at the first start after 10:00 UTC", () => {
    expect(morning("21T10:19", "22T10:17").build).toBe(true);
    expect(morning("21T10:19", "22T16:11").build).toBe(true); // the earlier starts never came
  });
  test("later starts the same day do nothing", () => {
    for (const now of ["22T11:43", "22T19:37", "23T02:05", "23T09:59"]) expect(morning("22T10:19", now).build, now).toBe(false);
    expect(morning("22T10:19", "23T10:17").build).toBe(true);
  });
  test("a start that GitHub delays past midnight still does the day it missed", () => {
    expect(morning("21T10:19", "23T01:30").build).toBe(true);
    expect(morning("23T01:31", "23T10:17").build).toBe(true);
  });
  test("publishing a change overnight doesn't use up the morning update", () => {
    expect(morning("22T06:06", "22T10:17").build).toBe(true);
  });
  test("a file without a date counts as old", () => {
    expect(morning(undefined, "22T10:17").build).toBe(true);
    expect(plan({ event: "schedule", sha: NEWER }, { builtAt: "soon", commit: LIVE }, at("22T10:17")).build).toBe(true);
  });
  test("it rebuilds the version that's live, so code that failed its checks never goes out with the morning's listings", () => {
    expect(morning("21T10:19", "22T10:17")).toEqual({ tests: false, build: true, commit: LIVE });
    for (const odd of [undefined, "", "main", `${LIVE}; rm -rf .`]) expect(plan({ event: "schedule", sha: NEWER }, { builtAt: "", commit: odd }, at("22T10:17")).commit).toBe(NEWER);
  });
  test("a change to the code is always checked, built, and published as itself", () => {
    expect(plan({ event: "push", sha: NEWER }, { builtAt: "2026-12-22T10:19:00Z", commit: LIVE }, at("22T11:43"))).toEqual({ tests: true, build: true, commit: NEWER });
    expect(plan({ event: "workflow_dispatch", listings: "no", sha: NEWER }, {}, at("22T11:43"))).toEqual({ tests: true, build: true, commit: NEWER });
  });
  test("the listings can be refreshed by hand", () => {
    const by = (listings: string) => plan({ event: "workflow_dispatch", listings, sha: NEWER }, { builtAt: "2026-12-22T10:19:00Z", commit: LIVE }, at("22T11:43"));
    expect(by("yes")).toEqual({ tests: false, build: true, commit: LIVE });
    expect(by("if today's are missing").build).toBe(false);
  });
});

describe("the age of the listings", () => {
  test("the browser version says when GitHub gathered them, not when this browser read the file", async () => {
    const { ctx } = makeCtx("2027-01-13T15:00:00Z");
    await execute(ctx, "discovery", "listings:x"); expect(runStatus(ctx).discovery.last!.at).toBe("2027-01-13T15:00:00.000Z");
    setRaw(ctx.db, "listings", "2027-01-11T10:19:00.000Z"); expect(runStatus(ctx).discovery.last!.at).toBe("2027-01-11T10:19:00.000Z");
  });
});
