import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

export interface Config {
  dataDir: string; host: string; port: number; origin: string; key: Buffer; cronSecret: string | null; setupCode: string | null;
  google: { id: string; secret: string } | null; emailTransport: "off" | "file" | "smtp"; smtpUrl: string; emailFrom: string;
  braveKey: string | null; aiModel: string; hasAiKey: boolean; demo: boolean;
}

export function loadConfig(env = process.env): Config {
  const dataDir = resolve(env.DATA_DIR || "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const host = env.HOST || "127.0.0.1", port = Number(env.PORT || 4173);
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!loopback && !env.APP_ORIGIN) throw new Error("Set APP_ORIGIN (for example https://shortlist.example.com) when HOST is not local.");
  if (!loopback && !env.SETUP_CODE) throw new Error("Set SETUP_CODE when HOST is not local, so nobody else can claim the account.");
  const transport = env.EMAIL_TRANSPORT || "off";
  if (!["off", "file", "smtp"].includes(transport)) throw new Error("EMAIL_TRANSPORT must be off, file, or smtp.");
  return {
    dataDir, host, port, origin: (env.APP_ORIGIN || `http://localhost:${port}`).replace(/\/$/, ""),
    key: loadKey(dataDir, env.APP_SECRET), cronSecret: env.CRON_SECRET || null, setupCode: env.SETUP_CODE || null,
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET } : null,
    emailTransport: transport as Config["emailTransport"], smtpUrl: env.SMTP_URL || "", emailFrom: env.EMAIL_FROM || "",
    braveKey: env.BRAVE_API_KEY || null, aiModel: env.AI_MODEL || "claude-opus-5-6", hasAiKey: !!env.ANTHROPIC_API_KEY,
    demo: env.SHORTLIST_DEMO === "1",
  };
}

/** Encrypts stored OAuth tokens. Generated once and kept beside the database unless APP_SECRET is set. */
function loadKey(dir: string, secret?: string): Buffer {
  if (secret) {
    const key = Buffer.from(secret, "base64");
    if (key.length !== 32) throw new Error("APP_SECRET must be 32 random bytes in base64. Create one with: openssl rand -base64 32");
    return key;
  }
  const file = join(dir, "secret.key");
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
  return Buffer.from(readFileSync(file, "utf8"), "base64");
}
