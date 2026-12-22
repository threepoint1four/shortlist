import type { SafeFetch } from "../../../server/safe-fetch.ts";

/** The only sites that let a web page read them directly. Everything else comes from the daily file. */
const OPEN = new Set(["boards-api.greenhouse.io", "api.lever.co", "api.ashbyhq.com"]);
export class PageError extends Error {}
export const boardFetch: SafeFetch = async (raw, o = {}) => {
  let u: URL;
  try { u = new URL(raw); } catch { throw new PageError("That isn't a valid web address."); }
  if (u.protocol !== "https:" || !OPEN.has(u.hostname)) throw new PageError("This site can't be read from the browser, so its details weren't filled in.");
  let res: Response;
  try { res = await fetch(u, { signal: AbortSignal.timeout(o.timeoutMs ?? 15_000), credentials: "omit", referrerPolicy: "no-referrer" }); }
  catch (e) { throw new PageError((e as Error).name === "TimeoutError" ? "The site took too long to answer." : "The site couldn't be reached."); }
  if (!res.ok) throw new PageError(`The site answered with an error (${res.status}).`);
  const body = await res.text();
  if (body.length > (o.maxBytes ?? 2_000_000)) throw new PageError("The page is too large to read.");
  return { url: res.url || u.href, status: res.status, type: res.headers.get("content-type") ?? "", body };
};
