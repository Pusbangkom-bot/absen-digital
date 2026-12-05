import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { cancelSession, createSession, gateHistory, listSessions, setGatePolicy, setSessionTeachers, updateSession } from "@/modules/activities";
import { sessionAction } from "@/modules/activities/interface/http";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Jadwal + status buka/tutup efektif (dihitung dari jam DB). `?riwayat=<sessionId>` → riwayat buka/tutup (M6, read-only). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const riwayat = new URL(req.url).searchParams.get("riwayat");
    if (riwayat !== null) return NextResponse.json(await gateHistory(id, routeId(riwayat)));
    return NextResponse.json(await listSessions(id));
  })(req);
}

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, sessionAction);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "create":
        return NextResponse.json(await createSession(id, { input: body.input, reason: body.reason ?? null, confirmWarnings: body.confirmWarnings ?? false, ...(body.teacherEntryIds ? { teacherEntryIds: body.teacherEntryIds } : {}) }, actor), { status: 201 });
      case "update":
        return NextResponse.json(await updateSession(id, body.sessionId, body.version, { input: body.input, reason: body.reason ?? null, confirmWarnings: body.confirmWarnings ?? false }, actor));
      case "cancel":
        return NextResponse.json(await cancelSession(id, body.sessionId, body.version, body.reason ?? null, actor));
      case "teachers":
        return NextResponse.json(await setSessionTeachers(id, body.sessionId, body.entryIds, body.reason ?? null, actor));
      case "gate": {
        const { action: _a, sessionId, formId, ...input } = body;
        void _a;
        return NextResponse.json(await setGatePolicy(id, sessionId, formId, input, actor));
      }
    }
  })(req);
}
