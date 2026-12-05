import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { retentionOverview, saveRetentionPolicy } from "@/modules/governance";
import { actorOf, parseJson } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

const text = (n: number) => z.string().max(n).nullable();
const body = z
  .object({
    classificationCode: text(60),
    classificationName: text(300),
    legalBasis: text(500),
    retentionTrigger: text(300),
    activePeriod: text(120),
    inactivePeriod: text(120),
    finalDisposition: z.enum(["BELUM_DITETAPKAN", "MUSNAH", "PERMANEN", "DINILAI_KEMBALI"]),
    verificationStatus: z.enum(["BELUM_DITETAPKAN", "DRAF", "TERVERIFIKASI"]),
    notes: text(1000),
    reason: z.string().max(600),
  })
  .strict();

/** M7: kebijakan retensi JRA (versi append-only). Tidak ada endpoint pemusnahan. */
export function GET(req: Request) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    return NextResponse.json(await retentionOverview());
  })(req);
}

export function POST(req: Request) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const b = await parseJson(req, body);
    return NextResponse.json(await saveRetentionPolicy(b, actorOf(session, req)));
  })(req);
}
