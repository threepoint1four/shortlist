import { QueryClient, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export const queries = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5_000, refetchOnWindowFocus: true, networkMode: import.meta.env.MODE === "pages" ? "always" : "online" } } });

/** True in the version that runs entirely in the browser (GitHub Pages). See web/src/local. */
export const WEB = import.meta.env.MODE === "pages";
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
/** The address inside the app, without the folder it's published under. */
export const here = () => location.pathname.slice(BASE.length) || "/";
export const icon = `${BASE}/icon.svg`;
const local = WEB ? import("./local/client.ts") : null;
void local?.then((l) => l.onChange(() => void queries.invalidateQueries({ queryKey: ["api"] })));

export class ApiError extends Error { status: number; constructor(m: string, status: number) { super(m); this.status = status; } }
export async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  if (local) {
    const a = await (await local).ask(path, method, body), d = JSON.parse(a.text || "null");
    if (a.status >= 400) throw new ApiError(d?.error ?? "Something went wrong.", a.status);
    return d;
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, ...(body instanceof FormData ? { body } : body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
  } catch { throw new ApiError("Shortlist's server isn't answering. Check that it's running, then try again.", 0); }
  const data = await res.json().catch(() => ({ error: "The server's answer couldn't be read." }));
  if (res.status === 401 && path !== "/login" && path !== "/session") queries.invalidateQueries({ queryKey: ["session"] });
  if (!res.ok) throw new ApiError(data.error ?? "Something went wrong.", res.status);
  return data;
}
export const useApi = <T,>(path: string | null, opts: { every?: number | false; keep?: boolean } = {}) =>
  useQuery<T, ApiError>({ queryKey: ["api", path], queryFn: () => api<T>(path!), enabled: !!path, refetchInterval: opts.every, ...(opts.keep !== false && { placeholderData: (p: any) => p }) });

/** A download link's address on the server, or a click that makes the file here. */
export const download = (path: string) => (local ? { href: "#", onClick: (e: React.MouseEvent) => { e.preventDefault(); void local.then((l) => l.download(path)).catch((x) => toast({ text: (x as Error).message, error: true })); } } : { href: `/api${path}`, download: true });

/** Makes a file and hands it to the browser right away. Says what went wrong instead of saving an error message as a file. */
export async function save(path: string) {
  if (local) return (await local).download(path);
  const r = await fetch(`/api${path}`); if (!r.ok) throw new ApiError((await r.json().catch(() => ({}))).error ?? "The file couldn't be made. Try again.", r.status);
  const link = document.createElement("a"); link.href = URL.createObjectURL(await r.blob()); link.download = /filename="(.+?)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "shortlist"; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

// ---------- toasts and undo ----------
export interface Toast { id: number; text: string; undoId?: string | null; error?: boolean; action?: { label: string; run: () => void } }
let toasts: Toast[] = [], seq = 0;
const subs = new Set<() => void>(), emit = () => subs.forEach((f) => f());
export const useToasts = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => toasts);
export const dropToast = (id: number) => { toasts = toasts.filter((t) => t.id !== id); emit(); };
export function toast(t: Omit<Toast, "id">) {
  const id = ++seq;
  toasts = [...toasts.slice(-2), { ...t, id }]; emit();
  setTimeout(() => dropToast(id), t.error ? 12_000 : t.undoId ? 9_000 : 4_500);
}
/** Runs a change, refreshes every view, and offers Undo. Failures stay visible and nothing pretends to have saved. */
export async function act<T extends object>(work: Promise<T>, text?: string | null): Promise<T | null> {
  try {
    const r = await work;
    if (text) toast({ text, undoId: (r as { undoId?: string }).undoId });
    void queries.invalidateQueries({ queryKey: ["api"] });
    return r;
  } catch (e) { toast({ text: (e as Error).message, error: true }); void queries.invalidateQueries({ queryKey: ["api"] }); return null; }
}
export async function undo(id: string) {
  toasts = toasts.filter((t) => t.undoId !== id); emit();
  if (await act(api(`/undo/${id}`, "POST", {}), "Undone")) dispatchEvent(new Event("shortlist:undone"));
}
export const lastUndo = () => [...toasts].reverse().find((t) => t.undoId)?.undoId;

// ---------- routing ----------
const nav = new Set<() => void>();
window.addEventListener("popstate", () => nav.forEach((f) => f()));
export function go(to: string, replace = false) { history[replace ? "replaceState" : "pushState"](null, "", BASE + to); nav.forEach((f) => f()); }
export const useUrl = () => useSyncExternalStore((f) => { nav.add(f); return () => nav.delete(f); }, () => here() + location.search);
export function setParam(k: string, v: string | null, replace = false) {
  const u = new URL(location.href);
  v === null ? u.searchParams.delete(k) : u.searchParams.set(k, v);
  go(here() + u.search, replace);
}
let opener: HTMLElement | null = null;
/** Details open over the current page, so closing keeps its scroll, filters, and selection. */
export const openItem = (id: string) => { opener ??= document.activeElement as HTMLElement; setParam("open", id, new URLSearchParams(location.search).has("open")); };
export const closeItem = () => { setParam("open", null); const el = opener; opener = null; requestAnimationFrame(() => el?.isConnected && el.focus({ preventScroll: true })); };
export function A({ to, children, ...rest }: { to: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a href={BASE + to} {...rest} onClick={(e) => { rest.onClick?.(e); if (e.metaKey || e.ctrlKey || e.shiftKey || e.button || e.defaultPrevented) return; e.preventDefault(); go(to); }}>{children}</a>;
}

// ---------- small hooks ----------
export function stored<T>(key: string, initial: T): T { try { const s = localStorage.getItem(`shortlist:${key}`); return s ? JSON.parse(s) : initial; } catch { return initial; } }
export function store(key: string, v: unknown) { try { localStorage.setItem(`shortlist:${key}`, JSON.stringify(v)); } catch { /* private mode */ } }
export function useStored<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, set] = useState<T>(() => stored(key, initial));
  return [v, useCallback((n: T | ((p: T) => T)) => set((p) => { const next = typeof n === "function" ? (n as (p: T) => T)(p) : n; store(key, next); return next; }), [key])];
}
const AWAY = 4 * 36e5;
/** When your last look at Discover ended, so what turned up since then can be called new. Four hours away ends a visit. */
export function useLastVisit(): string {
  const [since, set] = useState("");
  useEffect(() => {
    const note = () => { try { const v = JSON.parse(localStorage.getItem("shortlist:visit") ?? "{}"), from = v.last && Date.now() - Date.parse(v.last) > AWAY ? v.last : v.since ?? ""; localStorage.setItem("shortlist:visit", JSON.stringify({ last: new Date().toISOString(), since: from })); set(from); } catch { /* private mode */ } };
    const tick = () => { if (document.visibilityState === "visible") note(); }, t = setInterval(tick, 60_000);
    note(); document.addEventListener("visibilitychange", note);
    return () => { note(); clearInterval(t); document.removeEventListener("visibilitychange", note); };
  }, []);
  return since;
}
/** "9 AM", "yesterday", "Friday", "Dec 3". */
export function sinceWhen(iso: string): string {
  const d = new Date(iso), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5);
  return days < 1 ? d.toLocaleTimeString("en-US", { hour: "numeric" }) : days === 1 ? "yesterday" : days < 7 ? d.toLocaleDateString("en-US", { weekday: "long" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
/** "" follows the device. The choice is applied before the first paint in main.tsx. */
export type Theme = "" | "light" | "dark";
export const paint = (t: Theme) => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
export function useTheme(): [Theme, (t: Theme) => void] { const [t, set] = useStored<Theme>("theme", ""); return [t, (n) => { set(n); paint(n); }]; }
export function useMedia(q: string) {
  const [m, set] = useState(() => matchMedia(q).matches);
  useEffect(() => { const l = matchMedia(q), f = () => set(l.matches); l.addEventListener("change", f); return () => l.removeEventListener("change", f); }, [q]);
  return m;
}
export function useDebounced<T>(v: T, ms = 160) { const [d, set] = useState(v); useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }
export const ago = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : m < 2880 ? "yesterday" : m < 43200 ? `${Math.round(m / 1440)} days ago` : new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not scheduled");
export const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const typing = (e: KeyboardEvent | React.KeyboardEvent) => { const t = e.target as HTMLElement; return t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && (t as HTMLInputElement).type !== "checkbox"; };
