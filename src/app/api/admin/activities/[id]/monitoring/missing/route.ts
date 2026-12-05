import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { routeId } from "@/modules/master-data/interface/http";
import { missingNames } from "@/modules/monitoring";
import { missingQuery } from "@/modules/monitoring/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** Nama SELURUH yang belum mengisi pada satu sesi (untuk "Salin daftar"). Isi tidak dicatat ke log. */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const q = missingQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!q.success) throw new AppError("VALIDATION_FAILED");
    return NextResponse.json(await missingNames(id, q.data.form, q.data.sesi));
  })(req);
}
