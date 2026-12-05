import { requireAdminPage } from "@/modules/auth/interface/server";
import { AppShell } from "./_components/app-shell";

export const dynamic = "force-dynamic";

/**
 * Layout admin. Catatan: otorisasi juga dipanggil di SETIAP page (layout tidak
 * dirender ulang pada navigasi klien), lihat requireAdminPage().
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { session, csrfToken } = await requireAdminPage();
  return (
    <AppShell csrfToken={csrfToken} idleExpiresAt={session.idleExpiresAt.toISOString()}>
      {children}
    </AppShell>
  );
}
