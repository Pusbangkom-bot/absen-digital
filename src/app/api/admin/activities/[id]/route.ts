import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import {
  changeCategory,
  deleteActivity,
  deletePreview,
  duplicateActivity,
  getActivity,
  publish,
  publishCheck,
  setFormTolerance,
  setNarasumberEnabled,
  setNonTrainingSchedule,
  setOptions,
  updateInfo,
} from "@/modules/activities";
import { activityAction } from "@/modules/activities/interface/http";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Detail kegiatan (+ evaluasi gate publikasi bila `?periksa=1`). Token TIDAK pernah dikirim di sini. */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const activity = await getActivity(id);
    // M5: pratinjau hapus (status & jumlah catatan terbaru dari DB; informasi saja).
    if (new URL(req.url).searchParams.get("hapus") === "1") return NextResponse.json({ preview: await deletePreview(id) });
    const check = new URL(req.url).searchParams.get("periksa") === "1" ? await publishCheck(id) : null;
    return NextResponse.json({ activity, check });
  })(req);
}

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, activityAction);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "update":
        return NextResponse.json(await updateInfo(id, body.version, body.patch, body.reason ?? null, actor));
      case "category":
        return NextResponse.json(await changeCategory(id, body.version, body.categoryCode, body.confirmReset ?? false, actor));
      case "options":
        return NextResponse.json(await setOptions(id, body.version, { ...(body.attendanceMode ? { attendanceMode: body.attendanceMode } : {}), ...(body.allowOther !== undefined ? { allowOther: body.allowOther } : {}) }, actor));
      case "narasumber":
        return NextResponse.json(await setNarasumberEnabled(id, body.version, body.enabled, actor));
      case "tolerance":
        return NextResponse.json(await setFormTolerance(id, body.version, body.formId, body.before, body.after, actor));
      case "publish":
        return NextResponse.json(await publish(id, body.version, body.ackKey, actor));
      case "delete":
        return NextResponse.json(await deleteActivity(id, body.version, body.reason, body.confirmText ?? null, actor));
      case "duplicate":
        return NextResponse.json(await duplicateActivity(id, { createKey: body.createKey, name: body.name, shiftDays: body.shiftDays }, actor));
      case "nontraining-schedule":
        return NextResponse.json(await setNonTrainingSchedule(id, body.version, { mode: body.mode, start: body.start, end: body.end, ...(body.perDay ? { perDay: body.perDay } : {}) }, actor));
    }
  })(req);
}
