import type { Metadata } from "next";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { DirectoryPage, type SearchParams } from "../_components/master/directory-page";

export const metadata: Metadata = { title: "Database Pegawai" };
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  return <DirectoryPage kind="INTERNAL" searchParams={searchParams} />;
}
