import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { getActivity, organizerOptions } from "@/modules/activities";
import { AppError } from "@/shared/errors";
import { ActivityWizard } from "../../../_components/activities/wizard";

export const metadata: Metadata = { title: "Draf Kegiatan" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lanjutkan draf (resume): data & langkah terakhir dimuat dari server. Kegiatan terpublikasi → Workspace. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const activity = await getActivity(id).catch((err: unknown) => {
    if (err instanceof AppError && err.code === "NOT_FOUND") notFound();
    throw err;
  });
  if (activity.status !== "DRAF") redirect(`/kegiatan/${id}`);
  return <ActivityWizard key={id} initial={activity} organizers={await organizerOptions()} />;
}
