import type { Metadata } from "next";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { ImportWizard } from "../../_components/master/import-wizard";

export const metadata: Metadata = { title: "Impor Excel — Database Eksternal" };
export const dynamic = "force-dynamic";

export default async function Page() {
  await requireAdminPage();
  return <ImportWizard initialKind="EXTERNAL" />;
}
