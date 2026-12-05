import { NextResponse } from "next/server";
import { z } from "zod";
import { auxOverview, disableAuxForm, enableAuxForm, saveKitConfig, setAuxWindow, setCheckinLocation } from "@/modules/activities";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const auxType = z.enum(["SEMINAR_KIT", "CHECKIN"]);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^\d{2}:\d{2}$/);
/** M6.1: aksi administrasi pendukung (allowlist ketat). */
const auxAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable"), formType: auxType }).strict(),
  z.object({ action: z.literal("disable"), formType: auxType }).strict(),
  z.object({ action: z.literal("window"), formType: auxType, startDate: date, startTime: time, endDate: date, endTime: time, reason: z.string().max(600).nullable().optional() }).strict(),
  z.object({ action: z.literal("location"), location: z.string().max(400) }).strict(),
  z.object({ action: z.literal("kit"), expectedVersionNo: z.number().int().min(1).max(100_000).nullable(), items: z.array(z.object({ id: z.string().uuid().nullable().optional(), label: z.string().max(400) }).strict()).max(60) }).strict(),
]);

/** Ringkasan form pendukung + riwayat versi kit (tanpa data pribadi). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    return NextResponse.json(await auxOverview(id));
  })(req);
}

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, auxAction);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "enable":
        return NextResponse.json(await enableAuxForm(id, body.formType, actor));
      case "disable":
        await disableAuxForm(id, body.formType, actor);
        return NextResponse.json({ ok: true });
      case "window":
        return NextResponse.json(await setAuxWindow(id, body.formType, { startDate: body.startDate, startTime: body.startTime, endDate: body.endDate, endTime: body.endTime, reason: body.reason ?? null }, actor));
      case "location":
        await setCheckinLocation(id, body.location, actor);
        return NextResponse.json({ ok: true });
      case "kit":
        return NextResponse.json(await saveKitConfig(id, body.expectedVersionNo, body.items.map((i) => ({ id: i.id ?? null, label: i.label })), actor));
    }
  })(req);
}
