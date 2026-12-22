import { describe, expect, test } from "vitest";
import { DEFAULTS } from "../server/settings.ts";
import { checkEligibility } from "../server/text.ts";
import { excerpt } from "../server/excerpt.ts";
import type { Profile } from "../shared/model.ts";
import { one, run } from "../server/db.ts";
import { actOnDiscovery, ingest, rescore } from "../server/discovery.ts";
import { loadItems, updateOpp } from "../server/opps.ts";
import { saveSettings } from "../server/settings.ts";
import { makeCtx } from "./helpers.ts";

// The wording comes from real postings that were recommended to a first-year by mistake, or that must stay recommended.
const DAY = "2026-12-22", first: Profile = { ...DEFAULTS.profile, year: "first-year" }, known: Profile = { ...first, graduation: "2030-05" };
const of = (text: string, p = first, degrees: string[] = []) => checkEligibility(`Software Engineer Intern. ${text}`, degrees, p, "", DAY);
const BOTH = ["Bachelor's", "Master's"];

describe("a first-year isn't sent to roles for graduate students", () => {
  test.each([
    "Currently pursuing a Master's degree or PhD in Software engineering or similar degrees.",
    "Currently pursuing a graduate degree (Master's or PhD) in Computer Science or a related technical field",
    "Currently enrolled in a Master's program in Computer Science, Data Science, or a related field",
    "- Bachelor's degree or equivalent experience, currently pursuing a PhD or MS in Computer Science, Physics, or another quantitative field",
    "- Are enrolled in or have recently completed a PhD in ML, AI, statistics, or a closely related field",
    "MS or PhD Candidate in Electrical Engineering, Physics, Computer Science or similar",
    "We are looking for an MS or PhD Candidate to fill the internship position within a Photonics team.",
    "Graduate student (Master's or PhD) pursuing a degree in Computer Science, Robotics, or a related field.",
    "Masters or PhD Students who are graduating in 2028 or after 2027 September.",
    "Currently working towards a M.S. or Ph.D. in computer science, robotics, or a related engineering program",
    "- The internship is open to students currently enrolled in a PhD program.",
    "IMC welcomes applications from PhD students at accredited universities worldwide.",
    "A PhD in a relevant field is required.",
  ])("%s", (line) => {
    for (const degrees of [[], BOTH, ["Bachelor's"]]) { const r = of(`You will build tools.\n${line}\nHourly PhD Pay\n$70`, first, degrees); expect(r.state).toBe("ineligible"); expect(r.notes.join()).toMatch(/PhD|master's|graduate/i); }
    expect(of(line, { ...first, year: "phd" }).state).not.toBe("ineligible");
  });
  test.each([
    "Actively pursuing a Bachelor's or Master's degree in Computer Science.",
    "Currently working towards a B.S., M.S., Ph.D., or advanced degree in computer science",
    "Currently enrolled in a degree (undergraduate, Master's, or PhD) in CS or a related field.",
    "- Progress towards a Bachelor’s, Master’s, or PhD degree in Computer Science",
    "You do not need a PhD, a publication record, or a conventional ML research background.",
    "Research engineers who have developed insights no PhD program teaches",
    "Forward was founded in 2013 by four Stanford Ph.D.s, building the industry's first network digital twin.",
    "The hourly rate for this position is $47/hr for Undergrad, $53/hr for Graduate students, and $70/hr for PhD students.",
    "The program encourages participants to pursue graduate degrees in STEM disciplines.",
    "Ph.D. students as mentors and faculty as seminar speakers will build confidence and motivate students to pursue graduate studies.",
    "Close to 70% of alumni are now permanently employed in the field or pursuing graduate degrees in ecology.",
    "WAM brings together mathematicians at all career stages, including undergraduate students, graduate students, and faculty.",
    "Must be enrolled in a bachelor’s degree or graduate program",
    "A Graduate student mentor works with each REU student throughout the program.",
    "Enrichment activities include instruction in lab techniques, weekly seminars, and a graduate student panel.",
    "They will receive guidance on graduate school applications and life as a graduate student.",
    "First- and Second-Year University Students; Rolling Review; Introduction to 2028 Internship and Graduate Programmes) — Deadline: March 21, 2027",
  ])("still open: %s", (line) => { expect(of(line).state).not.toBe("ineligible"); expect(of(line, first, BOTH).state).not.toBe("ineligible"); });
  test("a preference for graduate students is said, not hidden", () => {
    const r = of("Pursuing Masters or PhD in Computer Science preferred.", first, ["Bachelor's", "Master's", "PhD"]);
    expect(r.state).toBe("uncertain"); expect(r.checks).toContain("Prefers graduate students");
  });
});

describe("a first-year isn't sent to roles for other years", () => {
  test("first-year master's students aren't first-years", () => {
    const r = of("We prefer candidates nearing completion of a PhD in NLP.\nExceptional early-stage PhD students, 1st year master’s students and junior undergraduates are also encouraged to apply");
    expect(r.notes.join()).not.toContain("Open to first-years"); expect(r.state).not.toBe("eligible"); expect(r.checks).toContain("Prefers graduate students");
  });
  test.each([
    "Please note we are unable to accept applications from first-year undergraduate students or recent graduates who are not enrolled in a program",
    "Currently enrolled full- or part-time in an undergraduate program as a second to fourth-year student or enrolled in a graduate program",
    "First-years are not eligible for this program.",
    "Rising senior enrolled full-time and pursuing a Bachelor's or Master's degree in Computer Science.",
    "Rising senior or recent graduate in Computer Science or a related field;",
    "- Rising seniors or recent graduates in Computer Science or a related field.",
    "Five Rings LINK 2027 (Current sophomores (students in their second year of university))",
    "You are a current junior studying computer science.",
  ])("%s", (line) => { expect(of(line).state).toBe("ineligible"); });
  test.each([
    "This summer research program gives ten undergraduate students, mostly rising juniors and seniors, the chance to spend ten weeks with faculty.",
    "Preference will be given to rising second and third years.",
    "Students that are in their sophomore or junior year are encouraged to apply.",
    "The project will support the training of 10 community or junior college students per year.",
    "The program develops the mentoring skills of junior researchers and junior faculty.",
    "Rising sophomores, juniors, and seniors may apply.",
    "Penultimate or final year ideal, though all years are welcome to apply.",
  ])("still possible: %s", (line) => { expect(of(line).state).not.toBe("ineligible"); });
  test("high school graduates not yet entering their third year includes first-years", () => { expect(of("High School Graduates Not Yet Entering Their Third Year of College; at least 18.").state).toBe("eligible"); });
});

describe("graduation dates", () => {
  test.each(["Must be planning on graduating in 2028.", "You will graduate in fall 2027 or spring 2028 with a degree in Computer Science", "Pursuing a Bachelor's degree and graduating by June 2028", "Only for undergraduate students with Spring 2028 graduation dates.", "Candidates pursuing a Bachelor's or Master's degree must be graduating and obtaining the degree by June of 2028."])("ruled out from the class year alone: %s", (line) => {
    const r = of(line); expect(r.state).toBe("ineligible"); expect(r.notes.join()).toContain("first-years usually finish in 2030"); expect(of(line, known).state).toBe("ineligible");
    expect(of(line, { ...first, year: "junior" }).state).not.toBe("ineligible");
  });
  test("a date a first-year could meet is left to check", () => {
    for (const line of ["Graduating between December 2028 and June 2030.", "Students graduating in 2029"]) { const r = of(line); expect(r.state).toBe("uncertain"); expect(r.checks.join()).toContain("Add yours in Settings"); }
    expect(of("Graduating between December 2028 and June 2030.", known).state).toBe("eligible");
  });
});

test("the public listings file always keeps the line that says which degree is needed", () => {
  const filler = Array.from({ length: 60 }, (_, i) => `The salary for location ${i} is $${50 + i} per hour, and housing help is available.`).join("\n");
  const x = excerpt(`About the role\nYou will build tools.\n${filler}\nCurrently pursuing a Master's degree or PhD in Software engineering.\nCurrently enrolled in an undergraduate program as a second to fourth-year student.`);
  expect(x).toContain("Currently pursuing a Master's degree or PhD"); expect(x).toContain("second to fourth-year"); expect(x.length).toBeLessThan(1800);
});

describe("something you saved that turns out to be for graduate students", () => {
  const LINE = "You will build tools.\nCurrently enrolled in a Master's program in Computer Science or a related field.";
  const saved = () => {
    const { ctx } = makeCtx(), { db } = ctx;
    run(db, "INSERT INTO sources (id, kind, label, config, enabled, created_at) VALUES ('s1','simplify','Test list','{}',1,'2027-01-01')");
    ingest(ctx, one(db, "SELECT * FROM sources WHERE id='s1'")!, [{ externalId: "a", title: "Data Platform Intern", organization: "Lightmatter", url: "https://example.org/a", category: "software", type: "role", season: "Summer 2027", degrees: ["Bachelor's"], description: LINE, availability: "open" } as never], false);
    const { opportunityId: id } = actOnDiscovery(ctx, one(db, "SELECT id FROM discoveries")!.id, "shortlist") as { opportunityId: string };
    run(db, "UPDATE opportunities SET eligibility='Listed for bachelor''s students', eligibility_state='uncertain' WHERE id=?", id); // as an earlier version left it
    return { ctx, id, now: () => one(db, "SELECT * FROM opportunities WHERE id=?", id)!, item: () => loadItems(ctx, "id=?", [id])[0]! };
  };
  test("it stays on your list and says exactly why", () => {
    const { ctx, now, item } = saved(); saveSettings(ctx.db, { profile: first }); rescore(ctx);
    expect(now()).toMatchObject({ eligibility_state: "ineligible", archived_at: null, status: "interested" }); expect(now().eligibility).toContain("Asks for master's students"); expect(item()).toMatchObject({ lane: "skip", weak: "Asks for master's students" });
  });
  test("what you wrote yourself is never replaced", () => {
    const { ctx, id, now, item } = saved(); updateOpp(ctx, id, { eligibility: "Recruiter said first-years are fine" }); saveSettings(ctx.db, { profile: first }); rescore(ctx);
    expect(now().eligibility).toBe("Recruiter said first-years are fine"); expect(item().weak).toBe("You don't meet the requirements");
  });
  test("Keep it anyway puts it back with the rest", () => {
    const { ctx, id, item } = saved(); saveSettings(ctx.db, { profile: first }); rescore(ctx); updateOpp(ctx, id, { priority: "starred" }); rescore(ctx);
    expect(item()).toMatchObject({ lane: "apply", weak: "" });
  });
});
