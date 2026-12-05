import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { previewScheduleImport, SCHEDULE_IMPORT_LIMITS } from "@/modules/activities";
import { actorOf, enforceUploadRate, readUpload, routeId } from "@/modules/master-data/interface/http";
import { uploadMaxBytes } from "@/shared/config/deploy-target";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Unggah jadwal .xlsx → PRATINJAU (staging privat 60 menit, tanpa menulis sesi). Batas 5 MB saat streaming. */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    await enforceUploadRate(session.sessionId);
    let fileName = "jadwal.xlsx";
    try {
      fileName = decodeURIComponent(req.headers.get("x-file-name") ?? "jadwal.xlsx");
    } catch {
      /* default */
    }
    const bytes = await readUpload(req, Math.min(SCHEDULE_IMPORT_LIMITS.maxFileBytes, uploadMaxBytes()));
    return NextResponse.json(await previewScheduleImport(id, { fileName, bytes }, actorOf(session, req)));
  })(req);
}
