import { NextResponse } from "next/server";
import { z } from "zod";
import { listOtherEntries, otherCandidates, resolveOther } from "@/modules/activities";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const body = z
  .object({ entryId: z.string().uuid(), action: z.enum(["VERIFIED_EXTERNAL", "LINKED_MASTER", "PROMOTED_MASTER", "REOPENED"]), personId: z.string().uuid().nullable().optional(), reason: z.string().max(600), confirmPossibleDuplicate: z.boolean().optional() })
  .strict();

/** M7: peserta Lainnya (nonpelatihan) — daftar & kandidat master (NIP disamarkan). Admin saja. */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const entry = new URL(req.url).searchParams.get("kandidat");
    if (entry) return NextResponse.json({ candidates: await otherCandidates(id, routeId(entry)) });
    return NextResponse.json({ entries: await listOtherEntries(id) });
  })(req);
}

/** Resolusi manual (append-only; snapshot/TTD tidak berubah). Admin + CSRF. */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const b = await parseJson(req, body);
    return NextResponse.json(await resolveOther(id, b.entryId, { action: b.action, personId: b.personId ?? null, reason: b.reason, confirmPossibleDuplicate: b.confirmPossibleDuplicate ?? false }, actorOf(session, req)));
  })(req);
}
