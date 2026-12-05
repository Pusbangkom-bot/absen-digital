import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { IMPORT_LIMITS, previewImport } from "@/modules/master-data";
import { actorOf, enforceUploadRate, kindParam, readUpload } from "@/modules/master-data/interface/http";
import { uploadMaxBytes } from "@/shared/config/deploy-target";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

const meta = z.object({
  kind: kindParam,
  sheet: z.string().max(100).optional(),
  // Pemetaan kolom eksplisit dari admin: JSON {field: nomorKolom}.
  mapping: z.string().max(500).optional(),
});

/**
 * Unggah berkas → PRATINJAU (tanpa commit ke master). Body = byte berkas .xlsx mentah;
 * nama berkas di header `X-File-Name` (URI-encoded). Batas 5 MB ditegakkan saat streaming.
 */
export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  await enforceUploadRate(session.sessionId);
  const parsed = meta.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  let mapping: Record<string, number> | null = null;
  if (parsed.data.mapping) {
    try {
      const m = z.record(z.enum(["name", "nip", "rank", "position", "unit", "institution"]), z.number().int().min(1).max(50)).parse(JSON.parse(parsed.data.mapping));
      mapping = m;
    } catch {
      throw new AppError("VALIDATION_FAILED");
    }
  }
  let fileName = "berkas.xlsx";
  try {
    fileName = decodeURIComponent(req.headers.get("x-file-name") ?? "berkas.xlsx");
  } catch {
    /* nama tidak valid → default */
  }
  const bytes = await readUpload(req, Math.min(IMPORT_LIMITS.maxFileBytes, uploadMaxBytes()));
  const result = await previewImport(
    { kind: parsed.data.kind, fileName, bytes, sheetName: parsed.data.sheet ?? null, mapping },
    actorOf(session, req),
  );
  return NextResponse.json(result);
});
