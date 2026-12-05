import "server-only";
import { z } from "zod";
import { AppError } from "@/shared/errors";
import { SIGNATURE_LIMITS } from "../domain/signature";

/** Skema Zod endpoint publik M4 (validasi struktur; aturan bisnis di layanan). */
const token = z.string().max(64);
const uuid = z.string().uuid();

export const publicAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("state"), token }),
  z.object({ action: z.literal("names"), token, q: z.string().max(100).nullable().optional(), cursor: z.string().max(800).nullable().optional() }),
  z.object({ action: z.literal("identity"), token, entryId: uuid }),
  z.object({
    action: z.literal("submit"),
    token,
    sessionId: uuid,
    entryId: uuid.nullable().optional(),
    other: z
      .object({ name: z.string().max(400), nip: z.string().max(64).nullable(), positionTitle: z.string().max(600), institution: z.string().max(600) })
      .nullable()
      .optional(),
    idempotencyKey: uuid,
    signature: z.string().max(SIGNATURE_LIMITS.maxBase64Chars + 64),
    /** M6.1 Seminar Kit: versi yang ditampilkan + ID barang dicentang (≤ 50). */
    kit: z.object({ versionId: uuid, items: z.array(uuid).max(50) }).strict().nullable().optional(),
  }),
]);
export type PublicAction = z.infer<typeof publicAction>;

/** M7: pengisian ulang individual — token grant (43 karakter base64url) di BADAN permintaan. */
const grantToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const correctionAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("state"), token: grantToken }).strict(),
  z.object({
    action: z.literal("submit"),
    token: grantToken,
    idempotencyKey: uuid,
    signature: z.string().max(SIGNATURE_LIMITS.maxBase64Chars + 64),
    kit: z.object({ versionId: uuid, items: z.array(uuid).max(50) }).strict().nullable().optional(),
  }).strict(),
]);

/**
 * Baca badan JSON dengan batas byte SEBELUM parsing (Content-Length + streaming cap). Hanya application/json.
 */
export async function readJsonLimited(req: Request, maxBytes: number): Promise<unknown> {
  const ct = req.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(ct)) throw new AppError("VALIDATION_FAILED", { message: "Format permintaan tidak didukung." });
  const declared = Number(req.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", { message: "Ukuran data melebihi batas." });
  if (!req.body) throw new AppError("VALIDATION_FAILED");
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError("PAYLOAD_TOO_LARGE", { message: "Ukuran data melebihi batas." });
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new AppError("VALIDATION_FAILED");
  }
}
