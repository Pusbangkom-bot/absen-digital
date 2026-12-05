import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { routeId } from "@/modules/master-data/interface/http";
import { auxMissingNames, auxMonitoring } from "@/modules/monitoring";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const query = z.object({
  form: z.enum(["SEMINAR_KIT", "CHECKIN"]),
  mode: z.enum(["list", "items"]).optional(),
  filter: z.enum(["ALL", "SUDAH", "BELUM", "LENGKAP", "SEBAGIAN"]).optional(),
  q: z.string().max(100).optional(),
  hal: z.coerce.number().int().min(1).max(10_000).optional(),
  per: z.coerce.number().int().refine((n) => [25, 50, 100].includes(n)).optional(),
  missing: z.literal("1").optional(),
});

/** M6.1: monitoring Seminar Kit / Check-in (tanpa NIP/TTD). `missing=1` → nama belum mengisi (seluruh daftar). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!q.success) throw new AppError("VALIDATION_FAILED");
    const p = q.data;
    if (p.missing) return NextResponse.json(await auxMissingNames(id, p.form));
    return NextResponse.json(await auxMonitoring(id, p.form, { view: p.mode ?? "list", filter: p.filter ?? "ALL", q: p.q ?? null, page: p.hal ?? 1, pageSize: p.per ?? 25 }));
  })(req);
}
