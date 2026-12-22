import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Bell, CalendarDays, Compass, House, Layers, PanelLeft, Plus, Search, Send, Settings as Gear, Trash2 } from "lucide-react";
import "@fontsource-variable/hanken-grotesk";
import "./style.css";
import { todayIn } from "../../shared/dates.ts";
import { A, WEB, api, go, icon, lastUndo, paint, queries, typing, undo, useApi, useStored, useUrl, type ApiError } from "./lib.tsx";
import { Button, IconButton, Loading, Popover, Problem, Toasts } from "./ui.tsx";
import { AskHost, MoveHost } from "./actions.tsx";
import { AddHost, Palette, openAdd } from "./add.tsx";
import { Tracker } from "./tracker.tsx";
import { Detail } from "./detail.tsx";
import { ApplyMode, CalendarPage, Discover, Home, Inbox, Updates } from "./pages.tsx";
import { ImportPage, SettingsPage } from "./settings.tsx";

interface Session { signedIn: boolean; needsSetup: boolean; needsCode: boolean; demo: boolean; kept?: boolean }
const NAV = [["/", "Home", House], ["/discover", "Discover", Compass], ["/opportunities", "Opportunities", Layers], ["/applications", "Applications", Send], ["/calendar", "Calendar", CalendarDays]] as const;
const TITLES: Record<string, string> = { "/updates": "Email updates", "/import": "Import", "/deleted": "Deleted", "/apply": "Apply", "/settings": "Settings" };

function App() {
  const { data: s, error, refetch } = useQuery<Session, ApiError>({ queryKey: ["session"], queryFn: () => api("/session"), staleTime: Infinity });
  if (error) return <main className="gate"><Problem error={error} retry={refetch} /></main>;
  if (!s) return WEB ? <main className="gate"><p className="quiet">Opening your list…</p></main> : null;
  return s.signedIn ? <Shell demo={s.demo} kept={s.kept !== false} /> : <Gate s={s} />;
}
function Gate({ s }: { s: Session }) {
  const [pw, setPw] = useState(""), [code, setCode] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  return <main className="gate"><form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(""); try { await api(s.needsSetup ? "/setup" : "/login", "POST", { password: pw, code, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }); await queries.resetQueries(); } catch (x) { setError((x as Error).message); setBusy(false); } }}>
    <img src={icon} alt="" width={44} height={44} /><h1>{s.needsSetup ? "Set up Shortlist" : "Shortlist"}</h1>{s.needsSetup && <p>Choose a password. It keeps this tracker private to you.</p>}{s.demo && <p className="muted">Demo data. Sign in with the password printed by the demo command.</p>}
    {s.needsSetup && s.needsCode && <label className="field"><span>Setup code</span><input className="input" value={code} onChange={(e) => setCode(e.target.value)} required /></label>}
    <label className="field"><span>Password</span><input className="input" type="password" autoFocus autoComplete={s.needsSetup ? "new-password" : "current-password"} minLength={s.needsSetup ? 10 : undefined} value={pw} onChange={(e) => setPw(e.target.value)} required />{s.needsSetup && <small>At least 10 characters</small>}</label>
    {error && <p className="form-error" role="alert">{error}</p>}<Button kind="primary" type="submit" disabled={busy}>{s.needsSetup ? "Create my tracker" : "Sign in"}</Button></form></main>;
}

function Shell({ demo, kept }: { demo: boolean; kept: boolean }) {
  const url = useUrl(), path = url.split("?")[0]!, query = new URLSearchParams(url.split("?")[1]), open = query.get("open"), [slim, setSlim] = useStored("slim", false), [palette, setPalette] = useState(false);
  const { data: notes } = useApi<any>("/notifications", { every: 60_000 }), { data: settings } = useApi<any>("/settings", { every: settingsPoll }), today = todayIn(settings?.settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  // Links in the weekly email name a record directly.
  const direct = path.match(/^\/opportunities\/([\w-]{8,})$/)?.[1];
  useEffect(() => { if (direct) go(`/opportunities?open=${direct}`, true); }, [direct]);
  useEffect(() => { const k = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p && !document.querySelector("dialog[open]")); return; }
    if (typing(e) || document.querySelector("dialog[open]") || e.altKey) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "z" && !e.shiftKey) { const id = lastUndo(); if (id) { e.preventDefault(); void undo(id); } return; }
    if (!e.metaKey && !e.ctrlKey && e.key === "n") { e.preventDefault(); openAdd(); }
  }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, []);
  const title = NAV.find(([p]) => p === path)?.[1] ?? TITLES[`/${path.split("/")[1]}`] ?? "Not found";
  useEffect(() => { document.title = title === "Home" ? "Shortlist" : `${title} - Shortlist`; }, [title]);
  const wide = path === "/opportunities" || path === "/applications" || path === "/calendar" || path === "/import";
  const bell = <Popover label="Notifications" className="inbox-pop" button={(p) => <IconButton label={notes?.unread ? `Notifications, ${notes.unread} unread` : "Notifications"} {...p} className="bell"><Bell size={18} />{notes?.unread > 0 && <i />}</IconButton>}>{(close) => <Inbox data={notes} today={today} close={close} />}</Popover>;
  return <div className={`shell${slim ? " slim" : ""}${open ? " has-detail" : ""}`}>
    <a className="skip" href="#main">Skip to content</a>
    <nav className="sidebar" aria-label="Main"><div className="brand"><img src={icon} alt="" width={24} height={24} /><b>Shortlist</b><IconButton label={slim ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!slim} onClick={() => setSlim(!slim)}><PanelLeft size={16} /></IconButton></div>
      <button type="button" className="side-search" onClick={() => setPalette(true)} title="Search"><Search size={16} /><span>Search</span><kbd>{/Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd></button>
      <ul>{NAV.map(([to, l, Icon]) => <li key={to}><A to={to} title={l} aria-current={path === to ? "page" : undefined}><Icon size={18} /><span>{l}</span></A></li>)}</ul>
      <ul className="side-foot"><li><A to="/deleted" title="Deleted" aria-current={path === "/deleted" ? "page" : undefined}><Trash2 size={18} /><span>Deleted</span></A></li><li><A to="/settings/profile" title="Settings" aria-current={path.startsWith("/settings") ? "page" : undefined}><Gear size={18} /><span>Settings</span></A></li></ul></nav>
    <main id="main" className={wide ? "wide" : ""}><header className="page-head"><h1>{title}</h1>{demo && <span className="demo-tag">Demo data</span>}<span className="spacer" /><IconButton label="Search" className="phone-only" onClick={() => setPalette(true)}><Search size={18} /></IconButton>{bell}<A to="/settings/profile" className="icon-btn phone-only" aria-label="Settings"><Gear size={18} /></A><Button kind="primary" icon={<Plus size={16} />} onClick={() => openAdd()}><span>Add</span></Button></header>
      {!kept && <p className="notice warn">This window can't keep your list. Private windows forget it when they close, so open Shortlist in a normal window.</p>}{WEB && <SyncTrouble />}
      {path === "/" ? <Home /> : path === "/discover" ? <Discover /> : path === "/opportunities" ? <Tracker key="all" view="all" /> : path === "/applications" ? <Tracker key="apps" view="applications" /> : path === "/deleted" ? <Tracker key="deleted" view="all" archived /> : path === "/apply" ? <ApplyMode detail={!!open} /> : path === "/calendar" ? <CalendarPage /> : path === "/updates" ? <Updates /> : path === "/import" ? <ImportPage /> : path.startsWith("/settings") ? <SettingsPage /> : direct ? <Loading /> : <p className="quiet">There's no page here. <A to="/">Go to Home</A></p>}
    </main>
    {open && <Detail id={open} today={today} />}
    <MoveHost today={today} /><AskHost /><AddHost today={today} />{palette && <Palette close={() => setPalette(false)} />}<Toasts />
  </div>;
}
/** Only speaks up when syncing needs you. A dropped connection sorts itself out. */
function SyncTrouble() {
  const { data: s } = useApi<{ at: string | null; error: string | null } | null>("/sync");
  return s?.error && !/couldn't be reached|will try again/.test(s.error) ? <p className="notice warn">{s.error} <A to="/settings/sync">Open Sync</A></p> : null;
}
/** While a check is running, settings refresh often enough to show it finishing. */
const settingsPoll = 20_000;
try { paint(JSON.parse(localStorage.getItem("shortlist:theme") ?? '""')); } catch { /* private mode */ }
createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={queries}><App /></QueryClientProvider></StrictMode>);
