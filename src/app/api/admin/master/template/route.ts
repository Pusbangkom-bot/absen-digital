import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { importTemplate } from "@/modules/master-data";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

/** Unduh TEMPLATE impor (bukan ekspor data — DEC-063). Berisi contoh sintetis saja. */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind !== "INTERNAL" && kind !== "EXTERNAL") throw new AppError("VALIDATION_FAILED");
  const { fileName, bytes } = await importTemplate(kind);
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
});
