import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Token acak 256-bit, base64url. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(input: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(createHash("sha256").update(input, "utf8").digest());
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hmacBase64Url(key: string, message: string): string {
  return createHmac("sha256", key).update(message, "utf8").digest("base64url");
}

/** Perbandingan waktu-konstan untuk string. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
