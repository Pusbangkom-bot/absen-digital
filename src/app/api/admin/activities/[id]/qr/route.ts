import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { formQrPngFile, formQrPreview } from "@/modules/activities";
import { qrFormType } from "@/modules/activities/interface/http";
import { routeId } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * QR & tautan daftar hadir khusus admin terautentikasi (DEC-118, M4 §4). Butuh sesi admin + ID kegiatan;
 * respons no-store. `format=png` mengunduh berkas PNG hitam-putih (diuji dekode otomatis).
 */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const params = new URL(req.url).searchParams;
    const parsed = qrFormType.safeParse(params.get("form"));
    if (!parsed.success) throw new AppError("VALIDATION_FAILED");
    if (params.get("format") === "png") {
      const png = await formQrPngFile(id, parsed.data);
      const label = { PENGAJAR: "Daftar-Hadir-Pengajar", PESERTA: "Daftar-Hadir-Peserta", UMUM: "Daftar-Hadir", NARASUMBER: "Daftar-Hadir-Narasumber", SEMINAR_KIT: "Seminar-Kit", CHECKIN: "Check-in" }[parsed.data];
      return new NextResponse(new Uint8Array(png), {
        headers: { "Content-Type": "image/png", "Content-Disposition": `attachment; filename="QR-${label}.png"`, "X-Content-Type-Options": "nosniff" },
      });
    }
    return NextResponse.json(await formQrPreview(id, parsed.data));
  })(req);
}
