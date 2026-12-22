import { createHash } from "node:crypto";
import { decrypt, encrypt, token } from "./crypto.ts";
import { iso, type Ctx } from "./context.ts";
import { insert, one, run } from "./db.ts";
import { UserError } from "./settings.ts";

// Each connection asks for one read-only permission and nothing else.
export const PROVIDERS = {
  gmail: { scope: "https://www.googleapis.com/auth/gmail.readonly", label: "Gmail" },
  sheets: { scope: "https://www.googleapis.com/auth/spreadsheets.readonly", label: "Google Sheets" },
} as const;
export type Provider = keyof typeof PROVIDERS;
export const isProvider = (p: string): p is Provider => p in PROVIDERS;
const redirect = (ctx: Ctx) => `${ctx.config.origin}/api/google/callback`;

export function startConnect(ctx: Ctx, provider: Provider): string {
  if (!ctx.config.google) throw new UserError("Google isn't set up yet. The README explains how to add a client ID.");
  const state = token(), verifier = token();
  run(ctx.db, "DELETE FROM oauth_states WHERE expires_at<?", iso(ctx));
  insert(ctx.db, "oauth_states", { state, provider, verifier, expires_at: new Date(ctx.now().getTime() + 600_000).toISOString() });
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: ctx.config.google.id, redirect_uri: redirect(ctx), response_type: "code", scope: PROVIDERS[provider].scope, state, access_type: "offline", prompt: "consent",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })}`;
}
async function tokenCall(ctx: Ctx, body: Record<string, string>) {
  const g = ctx.config.google;
  if (!g) throw new UserError("Google isn't set up yet.");
  const res = await ctx.googleFetch("https://oauth2.googleapis.com/token", { method: "POST", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: g.id, client_secret: g.secret, ...body }) });
  const j = (await res.json()) as any;
  if (!res.ok) throw new UserError(j.error === "invalid_grant" ? "Google access has expired or was removed. Connect again." : "Google didn't accept the connection. Try again.");
  return j;
}
export async function finishConnect(ctx: Ctx, state: string, code: string): Promise<Provider> {
  const s = one(ctx.db, "DELETE FROM oauth_states WHERE state=? AND expires_at>? RETURNING *", state, iso(ctx));
  if (!s) throw new UserError("That sign-in link expired. Start again from Settings.");
  const t = await tokenCall(ctx, { grant_type: "authorization_code", code, redirect_uri: redirect(ctx), code_verifier: s.verifier }), provider = s.provider as Provider;
  if (!t.refresh_token || !String(t.scope).split(" ").includes(PROVIDERS[provider].scope)) throw new UserError(`${PROVIDERS[provider].label} access wasn't granted.`);
  let email = "";
  if (provider === "gmail") email = ((await (await ctx.googleFetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${t.access_token}` } })).json()) as any).emailAddress ?? "";
  run(ctx.db, "INSERT OR REPLACE INTO connections (provider,token,email,connected_at) VALUES (?,?,?,?)", provider, encrypt(ctx.config.key, t.refresh_token), email, iso(ctx));
  return provider;
}
export async function disconnect(ctx: Ctx, provider: Provider) {
  const c = one(ctx.db, "SELECT * FROM connections WHERE provider=?", provider);
  run(ctx.db, "DELETE FROM connections WHERE provider=?", provider);
  if (c) try { await ctx.googleFetch("https://oauth2.googleapis.com/revoke", { method: "POST", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: decrypt(ctx.config.key, c.token) }) }); } catch { /* the local copy is already gone */ }
}
export async function googleGet(ctx: Ctx, provider: Provider) {
  const c = one(ctx.db, "SELECT * FROM connections WHERE provider=?", provider);
  if (!c) throw new UserError(`Connect ${PROVIDERS[provider].label} first.`);
  const { access_token } = await tokenCall(ctx, { grant_type: "refresh_token", refresh_token: decrypt(ctx.config.key, c.token) });
  return async (url: string): Promise<any> => {
    for (let attempt = 0; ; attempt++) {
      const res = await ctx.googleFetch(url, { headers: { authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(30_000) });
      if ((res.status === 429 || res.status >= 500) && attempt < 3) { await ctx.sleep(1000 * 2 ** attempt); continue; }
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(res.status === 403 ? `${PROVIDERS[provider].label} refused access. Check that its API is enabled in your Google project.` : `${PROVIDERS[provider].label} answered with an error (${res.status}).`);
      return res.json();
    }
  };
}
