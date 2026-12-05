import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { buildScheduleTemplate } from "@/modules/activities";

export const dynamic = "force-dynamic";

/** Unduh TEMPLATE jadwal (bukan ekspor data kehadiran). Contoh sintetis saja. */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const bytes = await buildScheduleTemplate();
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="Template_Jadwal_Mata_Pelatihan.xlsx"',
      "X-Content-Type-Options": "nosniff",
    },
  });
});
