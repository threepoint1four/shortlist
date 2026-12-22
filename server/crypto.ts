import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const kdf = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const token = () => randomBytes(32).toString("base64url");
export const sameSecret = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}.${(await kdf(pw, salt, 64)).toString("base64")}`;
}
export async function checkPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(".").map((p) => Buffer.from(p, "base64")) as [Buffer, Buffer];
  return timingSafeEqual(await kdf(pw, salt, 64), hash);
}
export function encrypt(key: Buffer, text: string) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function decrypt(key: Buffer, data: string) {
  const b = Buffer.from(data, "base64"), d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
