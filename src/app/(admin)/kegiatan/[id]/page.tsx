import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { getActivity, organizerOptions } from "@/modules/activities";
import { AppError } from "@/shared/errors";
import { ActivityWorkspace } from "../../_components/activities/workspace";

export const metadata: Metadata = { title: "Ruang Kerja Kegiatan" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Activity Workspace untuk kegiatan terpublikasi. Draf dilanjutkan di wizard. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const activity = await getActivity(id).catch((err: unknown) => {
    if (err instanceof AppError && err.code === "NOT_FOUND") notFound();
    throw err;
  });
  if (activity.status === "DRAF") redirect(`/kegiatan/${id}/wizard`);
  return (
    <Suspense>
      <ActivityWorkspace key={id} initial={activity} organizers={await organizerOptions()} />
    </Suspense>
  );
}
