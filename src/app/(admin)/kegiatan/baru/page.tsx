import type { Metadata } from "next";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { organizerOptions } from "@/modules/activities";
import { ActivityWizard } from "../../_components/activities/wizard";

export const metadata: Metadata = { title: "Buat Kegiatan Baru" };
export const dynamic = "force-dynamic";

/** Smart Activity Wizard untuk draf baru. Draf dibuat di server saat jenis kegiatan dipilih (idempoten). */
export default async function Page() {
  await requireAdminPage();
  return <ActivityWizard initial={null} organizers={await organizerOptions()} />;
}
