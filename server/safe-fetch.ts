import { Agent, fetch as undiciFetch } from "undici";
import { lookup } from "node:dns";
import ipaddr from "ipaddr.js";

export interface FetchOptions { maxBytes?: number; timeoutMs?: number; headers?: Record<string, string>; accept?: string }
export interface FetchResult { url: string; status: number; type: string; body: string }
export type SafeFetch = (url: string, opts?: FetchOptions) => Promise<FetchResult>;
export class FetchError extends Error {}

export function isPublicIp(ip: string): boolean {
  try { return ipaddr.process(ip.replace(/^\[|\]$/g, "")).range() === "unicast"; } catch { return false; }
}
export function checkUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new FetchError("That isn't a valid web address."); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new FetchError("Only http and https links can be read.");
  if (u.username || u.password) throw new FetchError("Links with embedded credentials aren't read.");
  if (u.port && u.port !== "80" && u.port !== "443") throw new FetchError("Only standard web ports are read.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (ipaddr.isValid(host) ? !isPublicIp(host) : /(^|\.)(localhost|local|internal|home|lan)$/i.test(host) || !host.includes("."))
    throw new FetchError("Only public websites can be read.");
  return u;
}

// The address check happens at connect time, on the address actually dialed, so DNS rebinding can't slip past it.
const agent = new Agent({
  connect: {
    timeout: 10_000,
    lookup(host, options, cb) {
      lookup(host, { ...options, all: true }, (err, addrs) => {
        if (err) return cb(err, "", 4);
        const list = addrs as unknown as { address: string; family: number }[];
        if (!list.length || list.some((a) => !isPublicIp(a.address))) return cb(new FetchError("Only public websites can be read."), "", 4);
        if ((options as { all?: boolean }).all) return (cb as Function)(null, list);
        cb(null, list[0]!.address, list[0]!.family);
      });
    },
  },
});

export const safeFetch: SafeFetch = async (raw, o = {}) => {
  let url = checkUrl(raw);
  const max = o.maxBytes ?? 2_000_000, signal = AbortSignal.timeout(o.timeoutMs ?? 15_000);
  try {
    for (let hop = 0; hop < 6; hop++) {
      const res = await undiciFetch(url, {
        dispatcher: agent, redirect: "manual", signal,
        headers: { "user-agent": "Shortlist/1.0 (personal opportunity tracker)", accept: o.accept ?? "text/html,application/json,application/xml;q=0.9,*/*;q=0.5", ...o.headers },
      });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        const next = checkUrl(new URL(loc, url).href);
        if (next.origin !== url.origin) o = { ...o, headers: undefined }; // never forward API keys across origins
        url = next;
        continue;
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.byteLength;
        if (size > max) throw new FetchError("The page is too large to read.");
        chunks.push(chunk);
      }
      if (!res.ok) throw new FetchError(`The site answered with an error (${res.status}).`);
      return { url: url.href, status: res.status, type: res.headers.get("content-type") ?? "", body: Buffer.concat(chunks).toString("utf8") };
    }
    throw new FetchError("The link redirects too many times.");
  } catch (e) {
    if (e instanceof FetchError) throw e;
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof FetchError) throw cause;
    if ((e as Error).name === "TimeoutError") throw new FetchError("The site took too long to answer.");
    throw new FetchError("The site couldn't be reached.");
  }
};
