import { z } from "zod";
import { generatePocPdf } from "@/modules/documents";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { serverEnv } from "@/shared/config/env";
import { AppError } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Query = z.object({
  variant: z.enum(["peserta", "pengajar", "nonpelatihan"]),
  orientation: z.enum(["portrait", "landscape"]).default("portrait"),
});

/**
 * Unduh langsung PDF PoC (data sintetis) — hanya bila ENABLE_PDF_POC=1 (non-produksi).
 * Otorisasi admin diperiksa lebih dulu sehingga route ini tetap 401 tanpa sesi.
 */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  if (serverEnv().ENABLE_PDF_POC !== "1") throw new AppError("NOT_FOUND");
  const url = new URL(req.url);
  const parsed = Query.safeParse({
    variant: url.searchParams.get("variant") ?? undefined,
    orientation: url.searchParams.get("orientation") ?? undefined,
  });
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  let out: Awaited<ReturnType<typeof generatePocPdf>>;
  try {
    out = await generatePocPdf(parsed.data.variant, parsed.data.orientation);
  } catch {
    throw new AppError("PDF_RENDER_FAILED");
  }
  logger.info("pdf.poc.rendered", { variant: parsed.data.variant, orientation: parsed.data.orientation, bytes: out.pdf.length, durationMs: out.meta.durationMs });
  return new Response(new Uint8Array(out.pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${out.fileName}"; filename*=UTF-8''${encodeURIComponent(out.fileName)}`,
      "Content-Length": String(out.pdf.length),
      "X-Content-Type-Options": "nosniff",
    },
  });
});
