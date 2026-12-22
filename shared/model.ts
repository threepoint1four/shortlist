// Vocabulary shared by the server and the web client.

export const GROUPS = [
  { key: "saved", label: "Saved for later" },
  { key: "shortlisted", label: "Shortlisted" },
  { key: "preparing", label: "Preparing" },
  { key: "waiting", label: "Waiting" },
  { key: "next", label: "Next round" },
  { key: "closed", label: "Closed" },
] as const;
export type Group = (typeof GROUPS)[number]["key"];
export const ACTIVE_GROUPS: Group[] = ["shortlisted", "preparing", "waiting", "next"];
/** Order used by the list view: active work first, parked work last. */
export const LIST_ORDER: Group[] = ["shortlisted", "preparing", "waiting", "next", "saved", "closed"];

/** Your list arranged by what to do next, which is how the app opens it. */
export const LANES = [
  { key: "next", label: "Next round" },
  { key: "doing", label: "Started" },
  { key: "apply", label: "Apply now" },
  { key: "later", label: "Not open yet" },
  { key: "waiting", label: "Waiting to hear" },
  { key: "skip", label: "Probably skip" },
  { key: "closed", label: "Finished" },
] as const;
export type Lane = (typeof LANES)[number]["key"];

export const STATUSES = {
  saved: { label: "Saved", group: "saved" },
  watching: { label: "Watching for opening", group: "saved" },
  interested: { label: "Interested", group: "shortlisted" },
  planning: { label: "Plan to apply", group: "shortlisted" },
  applying: { label: "Applying", group: "preparing" },
  drafting: { label: "Drafting outreach", group: "preparing" },
  applied: { label: "Applied", group: "waiting" },
  contacted: { label: "Contacted", group: "waiting" },
  awaiting: { label: "Awaiting decision", group: "waiting" },
  assessment: { label: "Assessment", group: "next" },
  interview: { label: "Interview", group: "next" },
  meeting: { label: "Meeting", group: "next" },
  offer: { label: "Offer pending", group: "next" },
  accepted: { label: "Accepted", group: "closed" },
  confirmed: { label: "Confirmed", group: "closed" },
  declined: { label: "Declined", group: "closed" },
  rejected: { label: "Rejected", group: "closed" },
  withdrawn: { label: "Withdrawn", group: "closed" },
  skipped: { label: "Skipped", group: "closed" },
  completed: { label: "Completed", group: "closed" },
} as const satisfies Record<string, { label: string; group: Group }>;
export type Status = keyof typeof STATUSES;
export const STATUS_KEYS = Object.keys(STATUSES) as Status[];
export const groupOf = (s: Status): Group => STATUSES[s].group;
export const statusesIn = (g: Group) => STATUS_KEYS.filter((s) => STATUSES[s].group === g);

export const TYPES = {
  role: "Job or internship",
  program: "Program",
  outreach: "Research outreach",
} as const;
export type OppType = keyof typeof TYPES;

/** Statuses a drop into a visual group could mean. One entry means no question is needed. */
export function moveChoices(group: Group, type: OppType): Status[] {
  const out = type === "outreach";
  switch (group) {
    case "saved": return ["saved", "watching"];
    case "shortlisted": return ["interested", "planning"];
    case "preparing": return out ? ["drafting", "applying"] : ["applying"];
    case "waiting": return out ? ["contacted", "applied", "awaiting"] : ["applied", "awaiting", "contacted"];
    case "next": return out ? ["meeting", "interview", "assessment", "offer"] : ["assessment", "interview", "meeting", "offer"];
    case "closed": return out
      ? ["confirmed", "declined", "rejected", "withdrawn", "skipped", "completed"]
      : ["accepted", "declined", "rejected", "withdrawn", "skipped", "completed"];
  }
}

export const CATEGORIES = {
  software: "Software engineering",
  ai_ml: "AI and ML",
  startup: "Startups",
  quant: "Quantitative finance",
  research: "Research labs",
  reu: "REUs",
  summer: "Summer programs",
  math: "Math",
  fellowship: "Fellowships",
  competition: "Competitions",
  university: "University",
  other: "Other",
} as const;
export type Category = keyof typeof CATEGORIES;

/** Who a listing is for, by class year. */
export type Audience = "" | "open" | "under" | "soph";
export const AUDIENCES = { under: "First- and second-years only", soph: "Sophomores only", open: "First-years and others" } as const;
export const AUDIENCE_FILTERS: Record<"under" | "first", { label: string; is: Audience[] }> = { under: { label: "Underclassmen only", is: ["under", "soph"] }, first: { label: "First-years can apply", is: ["under", "open"] } };
export type Trait = "startup" | "sf" | "travel" | "housing" | "relocation";
/** Quick filters, and the traits that satisfy each one. */
export const AREA: Record<"startup" | "sf" | "help", Trait[]> = { startup: ["startup"], sf: ["sf"], help: ["travel", "housing", "relocation"] };
export const AREAS = { startup: "Startups", sf: "SF Bay Area", help: "Travel or housing help" } as const;

export const EVENT_TYPES = {
  opening: "Opens",
  deadline: "Deadline",
  target: "Personal target",
  recommendation: "Recommendation due",
  assessment: "Assessment",
  interview: "Interview",
  meeting: "Meeting",
  follow_up: "Follow up",
  decision: "Decision expected",
} as const;
export type EventType = keyof typeof EVENT_TYPES;
/** Opening, deadline, and target dates stop mattering once you apply, and every date does once it's over. */
export const eventMatters = (type: EventType, status: Status) => groupOf(status) !== "closed" && !(["waiting", "next"].includes(groupOf(status)) && ["opening", "deadline", "target"].includes(type));

export const AVAILABILITY = {
  unknown: "Unknown", upcoming: "Upcoming", open: "Open", rolling: "Rolling", closed: "Closed",
} as const;
export type Availability = keyof typeof AVAILABILITY;
export type Priority = "starred" | "normal" | "low";
export type Eligibility = "eligible" | "uncertain" | "ineligible";
export type Precision = "time" | "day" | "month";

export interface NextDate {
  date: string; time: string | null; type: EventType | "task"; precision: Precision; confirmed: boolean; overdue: boolean;
}
export interface NextAction { text: string; taskId: string | null; eventId: string | null; /** Set when nothing has been heard for a while: why it's time to ask, and since when. */ nudge?: { why: string; since: string } }

export interface OppItem {
  id: string; title: string; organization: string; category: Category; type: OppType; status: Status; group: Group;
  priority: Priority; season: string; availability: Availability; url: string | null; applyUrl: string | null;
  eligibilityState: Eligibility; extraction: "none" | "pending" | "done" | "failed";
  snoozedUntil: string | null; archivedAt: string | null; appliedOn: string | null; /** Held for the year you'd fit it. */ held: boolean;
  tags: string[]; next: NextAction; nextDate: NextDate | null; progress: { done: number; total: number };
  audience: Audience; traits: Trait[]; standing: number; location: string; compensation: string;
  lane: Lane; /** Why it's probably not worth your time. Empty when it is. */ weak: string;
  /** `score` is how pressing it is. `merit` is how good a fit it is. */
  score: number; merit: number; updatedAt: string;
}
export interface GroupPage { key: string; label: string; total: number; items: OppItem[] }

export interface Task {
  id: string; opportunityId: string; title: string; due: string | null; kind: "general" | "apply" | "reference" | "follow_up";
  dependsOnOther: boolean; doneAt: string | null; snoozedUntil: string | null;
}
export interface OppEvent {
  id: string; opportunityId: string; type: EventType; date: string; time: string | null; timezone: string | null;
  precision: Precision; confirmed: boolean; note: string; source: string; doneAt: string | null;
}
export interface OppLink { id: string; label: string; url: string; kind: "draft" | "resume" | "transcript" | "source" | "other" }
export interface Contact { id: string; name: string; role: string; email: string }
export interface HistoryEntry { id: number; kind: string; text: string; at: string; source: string }
export interface FieldMeta { field: string; source: string; confirmed: boolean; evidence: string; sourceUrl: string; checkedAt: string }

export interface OppDetail extends OppItem {
  eligibility: string; requirements: string; summary: string; notes: string;
  appliedUnknown: boolean; watch: boolean; watchCheckedAt: string | null; watchError: string | null; extractionError: string | null;
  research: { lab: string; professor: string; interests: string; papers: string; funding: string; outcome: string };
  tasks: Task[]; events: OppEvent[]; links: OppLink[]; contacts: Contact[]; history: HistoryEntry[]; fields: FieldMeta[];
  createdAt: string;
}

export interface Profile {
  school: string; year: "" | "first-year" | "sophomore" | "junior" | "senior" | "masters" | "phd";
  graduation: string; skills: string[]; interests: string[]; seasons: string[]; locations: string[]; remote: boolean;
  needsFunding: boolean; workAuth: "" | "us_citizen" | "permanent_resident" | "needs_sponsorship"; constraints: string;
  topics: Partial<Record<Category, number>>;
}
export interface Settings {
  timezone: string; discoveryTime: string; discoveryEnabled: boolean; reminderDays: number[];
  /** Weeks without a reply before a nudge to follow up. 0 turns them off. */ followUpWeeks: number;
  digest: { enabled: boolean; day: number; time: string; address: string; verified: boolean };
  gmailScanDays: number; aiEnabled: boolean; profile: Profile;
}

/** Where something on your list stands: sent, under way, saved, held for a later year, or finished. */
export type Mark = "applied" | "started" | "saved" | "later" | "done";
/** Something already on your list that a search in Discover turned up. */
export interface Mine { id: string; title: string; organization: string; season: string; mark: Mark; label: string; appliedOn: string | null }
export interface Match {
  id: string; from: "discovery" | "library"; opportunityId: string | null; title: string; organization: string; category: Category;
  season: string; url: string; location: string; compensation: string; state: "confirmed" | "check_first";
  eligibility: Eligibility; deadline: { date: string; confirmed: boolean; /** Set when only the month is known. */ precision?: "month" } | null; availability: Availability;
  reason: string; step: string; checks: string[]; source: string; evidenceUrl: string; checkedAt: string; postedAt: string | null;
  audience: Audience; traits: Trait[]; isNew?: boolean; weak?: string; /** Others from the same company, held back so one name can't fill the page. */ more?: number; similarTo?: { id: string; title: string; mark?: Mark } | null;
  /** Set once it's on your list. */ mark?: Mark;
  /** Set when you're too early for it: the season you'd fit, when it comes back, and whether that's already here. */ early?: { season: string; back: string; now: boolean }; /** This year's posting has ended. */ closed?: boolean;
  /** A few lines about the role, sent only when you go through them one at a time. */ about?: string;
}
