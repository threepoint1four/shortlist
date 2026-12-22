// Puts dates in the calendar you already use, on a phone or a computer.
import { useState, type ReactNode } from "react";
import { CalendarPlus, Download } from "lucide-react";
import { calendarTitle, googleLink, type CalendarDate } from "../../shared/calendar.ts";
import { save, store, stored, toast } from "./lib.tsx";
import { Button, Dialog, IconButton, MenuItem, Popover } from "./ui.tsx";

export const CALENDARS = { apple: "Apple Calendar", google: "Google Calendar" } as const;
export type CalendarApp = keyof typeof CALENDARS;
/** An iPhone or iPad opens the file by itself and offers to add it. Everything else puts it in Downloads. */
const OPENS_FILES = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/** Signed out, Google keeps the date through its sign-in on a computer, but drops it on a phone or tablet. */
const SIGN_IN_FIRST = OPENS_FILES || /Android/.test(navigator.userAgent);
const file = (path: string, what: string) => void save(path).then(() => { if (!OPENS_FILES) toast({ text: `Downloaded. Open the file to add ${what} to your calendar.` }); }, (e: Error) => toast({ text: e.message, error: true }));

/** Asks which calendar you use the first time it's pressed. After that, one press is enough. */
function Choose({ button, onPick }: { button: Parameters<typeof Popover>[0]["button"]; onPick: (app: CalendarApp) => void }) {
  return <Popover label="Which calendar do you use?" button={(b) => button({ ...b, onClick: () => { const app = stored<CalendarApp | "">("calendar-app", ""); if (app) onPick(app); else b.onClick(); } })}>{(close) => <div className="choose"><p>Which calendar do you use?</p>
    {(Object.keys(CALENDARS) as CalendarApp[]).map((k) => <MenuItem key={k} onClick={() => { store("calendar-app", k); close(); onPick(k); }}>{CALENDARS[k]}</MenuItem>)}<small>{SIGN_IN_FIRST && "If Google asks you to sign in, press the button again once you have. "}You can change this in Settings.</small></div>}</Popover>;
}
/** The button next to one date. */
export const AddDate = ({ d }: { d: CalendarDate }) => <Choose onPick={(app) => (app === "google" ? void open(googleLink(d), "_blank", "noopener,noreferrer") : file(`/export/calendar.ics?id=${encodeURIComponent(d.id)}`, "it"))}
  button={(b) => <IconButton label={`Add to your calendar: ${calendarTitle(d)}`} {...b} title="Add to your calendar" className="to-calendar"><CalendarPlus size={16} /></IconButton>} />;

/** Every date still ahead in one file. Google can't take a file from a link or its phone app, so it gets instructions. */
export function AddAll({ children }: { children?: ReactNode }) {
  const [steps, show] = useState(false), get = () => file("/export/calendar.ics", "the dates");
  return <><Choose onPick={(app) => (app === "google" ? show(true) : get())} button={(b) => <Button kind="quiet" icon={<CalendarPlus size={16} />} aria-label="Add every date to your calendar" title="Add every date to your calendar" {...b}><span>{children ?? "Add all"}</span></Button>} />
    {steps && <Dialog title="Add every date to Google Calendar" onClose={() => show(false)}><p className="muted">Google Calendar takes a file of dates only on a computer.</p><ol className="steps">
      <li><Button kind="primary" icon={<Download size={15} />} onClick={get}>Download the file</Button></li>
      <li><span>In Google Calendar, open <b>Settings</b>, then <b>Import & export</b>.</span></li>
      <li><span>Choose <b>Select file from your computer</b>, pick the file, and press <b>Import</b>.</span></li></ol>
      <p className="small muted">On your phone, press the calendar button next to a date to add it by itself.</p></Dialog>}</>;
}
