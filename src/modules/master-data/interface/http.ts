import "server-only";
import { z } from "zod";
import type { AdminSessionView } from "@/modules/auth";
import { uploadLimitLabel } from "@/shared/config/upload-limit";
import { AppError } from "@/shared/errors";
import { blockedSeconds, rateLimitKey, registerFailure } from "@/shared/security/rate-limit";
import type { Actor } from "../index";

export function actorOf(session: AdminSessionView, req: Request): Actor {
  return { sessionId: session.sessionId, requestId: req.headers.get("x-request-id") };
}

const MAX_JSON_BYTES = 64 * 1024;

/** Body JSON terbatas + validasi skema (tanpa detail internal pada galat). */
export async function parseJson<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_JSON_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", { message: "Permintaan terlalu besar." });
  let raw: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_JSON_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", { message: "Permintaan terlalu besar." });
    raw = JSON.parse(text);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("VALIDATION_FAILED");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  return parsed.data;
}

/** Membaca body unggahan dengan batas byte yang ditegakkan saat streaming (bukan hanya Content-Length). */
export async function readUpload(req: Request, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", { message: `Ukuran berkas melebihi batas ${uploadLimitLabel(maxBytes)}.` });
  if (!req.body) throw new AppError("VALIDATION_FAILED", { message: "Berkas tidak ditemukan." });
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new AppError("PAYLOAD_TOO_LARGE", { message: `Ukuran berkas melebihi batas ${uploadLimitLabel(maxBytes)}.` });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Batas unggah impor per sesi: 30 unggahan / 10 menit. */
const UPLOAD_POLICY = { maxFailures: 30, windowMs: 10 * 60_000, blockMs: 10 * 60_000 };

export async function enforceUploadRate(sessionId: string, now = new Date()): Promise<void> {
  const key = rateLimitKey("master-import", sessionId);
  const blocked = await blockedSeconds(key, now);
  if (blocked) throw new AppError("RATE_LIMITED", { message: "Terlalu banyak unggahan dalam waktu singkat. Coba lagi beberapa menit lagi.", retryAfterSeconds: blocked });
  await registerFailure(key, now, UPLOAD_POLICY);
}

export const uuid = z.string().uuid();
export const kindParam = z.enum(["INTERNAL", "EXTERNAL"]);
export const positionLevel = z.enum(["ESELON_I", "ESELON_II", "ESELON_III", "ESELON_IV", "NON_ESELON"]);

export const personFormSchema = z.object({
  name: z.string().max(400),
  nip: z.string().max(64).nullable(),
  positionTitle: z.string().max(600),
  workUnitId: uuid.nullable().optional(),
  institution: z.string().max(600).nullable().optional(),
  rank: z.string().max(20).nullable(),
  positionLevelOverride: positionLevel.nullable().optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
  confirmPossibleDuplicate: z.boolean().optional(),
});

export function routeId(value: string): string {
  const r = uuid.safeParse(value);
  if (!r.success) throw new AppError("NOT_FOUND");
  return r.data;
}
