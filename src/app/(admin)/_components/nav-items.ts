import {
  Activity,
  Building2,
  CalendarRange,
  FolderArchive,
  History,
  LayoutDashboard,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  /** false = belum diimplementasikan pada milestone ini; ditampilkan non-aktif, bukan tautan. */
  available: boolean;
};

export type NavGroup = { label: string; items: NavItem[] };

/**
 * Struktur navigasi (M8 §5.3): tiga kelompok ringkas. Tidak ada menu placeholder/nonaktif, tidak ada menu
 * Manajemen Pengguna. Unit Penyelenggara & Referensi Unit Kerja dikelola di Pengaturan.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Ruang Kerja",
    items: [
      { label: "Dashboard", href: "/", icon: LayoutDashboard, available: true },
      { label: "Kegiatan", href: "/kegiatan", icon: CalendarRange, available: true },
      { label: "Monitoring", href: "/monitoring", icon: Activity, available: true },
      { label: "Dokumen & Arsip", href: "/dokumen", icon: FolderArchive, available: true },
    ],
  },
  {
    label: "Data Master",
    items: [
      { label: "Database Pegawai", href: "/pegawai", icon: Users, available: true },
      { label: "Database Eksternal", href: "/eksternal", icon: Building2, available: true },
    ],
  },
  {
    label: "Administrasi",
    items: [
      { label: "Riwayat Aktivitas", href: "/riwayat", icon: History, available: true },
      { label: "Pengaturan", href: "/pengaturan", icon: Settings, available: true },
    ],
  },
];

export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function titleFor(pathname: string): string {
  for (const g of NAV_GROUPS) for (const i of g.items) if (isActive(pathname, i.href)) return i.label;
  return "Absen Digital";
}
