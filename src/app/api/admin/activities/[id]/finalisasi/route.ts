import { NextResponse } from "next/server";
import { z } from "zod";
import { finalizationReadiness, reopenActivity } from "@/modules/activities";
import { cancelFinalization, finalizeActivitySnapshot, latestFinalizationJob, requestFinalization } from "@/modules/archive";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";
import { kickFinalizationWorker, pdfDelivery } from "@/modules/documents/interface/pdf-worker";
import { pdfEngine } from "@/shared/config/deploy-target";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const version = z.number().int().min(1).max(2_147_483_647);
/** M7: finalisasi (job persisten), pembatalan job, dan Buka Kembali — admin + CSRF + same-origin (allowlist ketat). */
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("finalize"), version, reason: z.string().max(600), confirm: z.string().max(16), requestKey: z.string().uuid() }).strict(),
  z.object({ action: z.literal("cancel"), jobId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("reopen"), version, reason: z.string().max(600), confirm: z.string().max(16) }).strict(),
]);

/** Kesiapan + job terakhir. Dipolling UI dengan `X-Absen-Background: 1` (tidak memperpanjang sesi). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    // Urutan WAJIB: job dulu, lalu kesiapan. Job SUCCEEDED & kegiatan FINAL di-commit dalam SATU transaksi, sehingga
    // bila job terbaca SUCCEEDED, pembacaan kesiapan sesudahnya pasti melihat FINAL (tidak ada pasangan basi
    // "DIPUBLIKASIKAN + SUCCEEDED" yang menghentikan polling dengan panel usang — temuan E2E M7).
    const job = await latestFinalizationJob(id);
    const readiness = await finalizationReadiness(id);
    return NextResponse.json({ readiness, job, pdfEngine: pdfEngine() });
  })(req);
}

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, action);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "finalize": {
        const delivery = pdfDelivery();
        if (delivery === "browser-print") {
          const job = await finalizeActivitySnapshot(id, { version: body.version, reason: body.reason, confirm: body.confirm, requestKey: body.requestKey }, actor);
          return NextResponse.json(job, { status: 200 });
        }
        const job = await requestFinalization(id, { version: body.version, reason: body.reason, confirm: body.confirm, requestKey: body.requestKey }, actor);
        if (delivery === "worker") await kickFinalizationWorker();
        return NextResponse.json(job, { status: 202 });
      }
      case "cancel":
        return NextResponse.json(await cancelFinalization(id, body.jobId, actor));
      case "reopen":
        return NextResponse.json(await reopenActivity(id, body.version, body.reason, body.confirm, actor));
    }
  })(req);
}
