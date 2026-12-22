import nodemailer from "nodemailer";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { UncertainSend } from "./context.ts";

export interface Message { to: string; subject: string; text: string; html: string }
export interface Mailer { ready: boolean; label: string; send(m: Message): Promise<void> }
/** Thrown when the message may already have been accepted, so sending again could duplicate it. */

export function createMailer(c: Config): Mailer {
  if (c.emailTransport === "file") return {
    ready: true, label: "Saving to data/outbox (nothing is emailed)",
    async send(m) {
      const dir = join(c.dataDir, "outbox");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.html`), `<!-- To: ${m.to} | Subject: ${m.subject} -->\n${m.html}`, { mode: 0o600 });
    },
  };
  if (c.emailTransport === "smtp" && c.smtpUrl && c.emailFrom) {
    const t = nodemailer.createTransport(c.smtpUrl);
    return {
      ready: true, label: "SMTP",
      async send(m) {
        try { await t.sendMail({ from: c.emailFrom, ...m }); }
        catch (e) {
          const err = e as { code?: string; command?: string; responseCode?: number };
          // Failures before the message body is sent, or an explicit refusal, are safe to retry.
          if (err.responseCode || ["EAUTH", "EDNS", "ECONNECTION", "EENVELOPE", "ETLS"].includes(err.code ?? "") || ["CONN", "AUTH", "EHLO", "MAIL FROM", "RCPT TO"].some((x) => err.command?.startsWith(x))) throw new Error(`The mail server refused the message (${err.code ?? err.responseCode}).`);
          throw new UncertainSend("The connection dropped while sending.");
        }
      },
    };
  }
  return { ready: false, label: "Not set up", async send() { throw new Error("Email delivery isn't set up."); } };
}
