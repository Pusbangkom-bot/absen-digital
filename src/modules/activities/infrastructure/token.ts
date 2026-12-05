import { randomBytes } from "node:crypto";

/**
 * Token daftar hadir (DEC-118): 256 bit acak kriptografis, base64url (43 karakter), tanpa PII,
 * tidak berurutan. Dibuat sekali saat daftar hadir dibentuk; stabil sepanjang lifecycle.
 */
export function generateFormToken(): string {
  return randomBytes(32).toString("base64url");
}
