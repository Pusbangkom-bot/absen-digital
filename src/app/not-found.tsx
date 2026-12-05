import Link from "next/link";
import { buttonVariants } from "@/shared/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-[13px] font-semibold uppercase tracking-[0.14em] text-accent-fg">404</p>
      <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg">Halaman tidak ditemukan</h1>
      <p className="max-w-sm text-sm text-fg-muted">Alamat yang Anda buka tidak tersedia.</p>
      <Link href="/" className={buttonVariants({ variant: "secondary" })}>
        Kembali ke Dashboard
      </Link>
    </main>
  );
}
