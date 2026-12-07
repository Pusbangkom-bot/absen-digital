import { NextResponse } from "next/server";
import { z } from "zod";
import { createGrant, listGrants, revokeGrant } from "@/modules/attendance";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), formType: z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"]), sessionId: z.string().uuid(), rosterEntryId: z.string().uuid(), reason: z.string().max(600), validHours: z.union([z.literal(1), z.literal(6), z.literal(12), z.literal(24)]) }).strict(),
  z.object({ action: z.literal("revoke"), grantId: z.string().uuid(), reason: z.string().max(600) }).strict(),
]);

/** M7: akses pengisian ulang individual (daftar status; token TIDAK pernah dikembalikan pada daftar). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const entry = new URL(req.url).searchParams.get("entri");
    return NextResponse.json({ grants: await listGrants(id, { rosterEntryId: entry && /^[0-9a-f-]{36}$/i.test(entry) ? entry : null }) });
  })(req);
}

/** Buat (tautan dikembalikan SEKALI, no-store) / cabut akses. Admin + CSRF + same-origin. */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, action);
    const actor = actorOf(session, req);
    if (body.action === "create") return NextResponse.json(await createGrant(id, { formType: body.formType, sessionId: body.sessionId, rosterEntryId: body.rosterEntryId, reason: body.reason, validHours: body.validHours }, actor), { status: 201 });
    return NextResponse.json(await revokeGrant(id, body.grantId, body.reason, actor));
  })(req);
}
