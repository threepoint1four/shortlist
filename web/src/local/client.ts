// The page's side of the browser version: sends each request to the background thread and waits for its answer.
import type { Answer } from "./worker.ts";

interface Ask { id: number; path: string; method: string; file?: File; body?: unknown }
const open = new Map<number, { ask: Ask; done: (a: Answer) => void }>();
let seq = 0, broken = "", stale = false, refresh = () => {}, worker = start();
export const onChange = (f: () => void) => { refresh = f; };
function start() {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "shortlist" });
  w.onmessage = (e: MessageEvent) => {
    const m = e.data as { answer?: Answer; changed?: boolean; broken?: string };
    if (m.answer) {
      open.get(m.answer.id)?.done(m.answer); open.delete(m.answer.id);
      if (stale && !open.size) { stale = false; setTimeout(refresh); }
    } else if (m.changed) { stale = open.size > 0; refresh(); } // answers already on their way may predate the change, so look again after them
    else if (m.broken) fail(m.broken === "download" ? "Shortlist couldn't finish loading. Check your connection, then reload the page." : "Shortlist couldn't open its storage in this browser. Reload the page. If that doesn't help, update your browser.");
  };
  w.onerror = () => fail("Shortlist couldn't start in this browser. It needs a current version of Safari, Chrome, Edge, or Firefox.");
  return w;
}
const no = (id: number, status: number, error: string): Answer => ({ id, to: "", status, type: "", text: JSON.stringify({ error }) });
function fail(why: string) { broken = why; for (const [id, { done }] of open) done(no(id, 500, why)); open.clear(); }
document.addEventListener("visibilitychange", () => worker.postMessage({ visible: !document.hidden }));
addEventListener("focus", () => worker.postMessage({ visible: true }));
// Safari keeps a page you've left in the background, and the next page would wait for it to give up the database, forever.
// So a page being put away stops its thread, and starts a new one if you come back to it.
addEventListener("pagehide", (e) => { if (e.persisted) worker.terminate(); });
addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  broken = ""; worker = start();
  for (const { ask, done } of [...open.values()]) if (ask.method === "GET") worker.postMessage({ ask }); else { open.delete(ask.id); done(no(ask.id, 503, "You left the page before that finished. Check it, then try again.")); }
  refresh();
});

export function ask(path: string, method: string, body?: unknown): Promise<Answer> {
  if (broken) return Promise.resolve(no(0, 500, broken));
  const file = body instanceof FormData ? (body.get("file") as File) : undefined, ask: Ask = { id: ++seq, path, method, ...(file ? { file } : body !== undefined && { body }) };
  return new Promise((done) => { open.set(ask.id, { ask, done }); worker.postMessage({ ask }); });
}
/** Exports are made in the background thread, then handed to the browser as an ordinary download. */
export async function download(path: string) {
  const a = await ask(path, "GET"), link = document.createElement("a");
  if (a.status !== 200) { let why; try { why = JSON.parse(a.text).error; } catch { /* no reason given */ } throw new Error(why ?? "The file couldn't be made. Try again."); }
  link.href = URL.createObjectURL(new Blob([a.text], { type: a.type })); link.download = a.name ?? "shortlist"; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}
