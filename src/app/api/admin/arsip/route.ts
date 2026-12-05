import { NextResponse } from "next/server";
import { archiveCenter } from "@/modules/archive";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";

export const dynamic = "force-dynamic";

/** M7: Pusat Arsip — daftar arsip final (metadata, berhalaman; byte tidak dimuat). */
export function GET(req: Request) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const p = new URL(req.url).searchParams;
    const state = p.get("status");
    return NextResponse.json(
      await archiveCenter({ q: p.get("q"), kind: p.get("jenis"), orientation: p.get("orientasi"), state: state === "BERLAKU" || state === "LAMA" ? state : null, page: Number(p.get("hal")) || 1 }),
    );
  })(req);
}
