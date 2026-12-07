import { redirect } from "next/navigation";
import { requireAdminPage } from "@/modules/auth/interface/server";

export const dynamic = "force-dynamic";

/** Alias route kompatibilitas menuju Pusat Arsip (`/dokumen`). */
export default async function ArsipRedirectPage() {
  await requireAdminPage();
  redirect("/dokumen");
}
