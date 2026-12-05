import { Archive, Building, Clock, Landmark, MonitorSmartphone, Palette, ShieldCheck, Timer } from "lucide-react";
import type { Metadata } from "next";
import { listActiveSessions } from "@/modules/auth";
import { listOrganizers, listWorkUnits } from "@/modules/master-data";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { tanggalJamWib } from "@/shared/time";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ThemeSelector } from "@/shared/ui/theme";
import { OrganizerManager, WorkUnitManager } from "./master-units";
import { RetentionPolicyCard } from "./retention-policy";
import { RevokeAllButton } from "./revoke-all-button";
import { retentionOverview } from "@/modules/governance";

export const metadata: Metadata = { title: "Pengaturan" };
export const dynamic = "force-dynamic";

function SectionIcon({ icon: Icon }: { icon: typeof Palette }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-[11px] border border-accent/40 bg-surface text-accent-fg shadow-[0_8px_20px_-12px_var(--glow-gold)]"
    >
      <Icon className="size-[18px]" strokeWidth={1.6} />
    </span>
  );
}

function Stat({ icon: Icon, label, value, testId }: { icon: typeof Clock; label: string; value: string; testId?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-[12px] border border-glass-line bg-surface/60 px-4 py-3">
      <Icon className="size-4 shrink-0 text-accent-fg" strokeWidth={1.75} aria-hidden="true" />
      <dl className="flex min-w-0 flex-col">
        <dt className="text-[12px] text-fg-muted">{label}</dt>
        <dd className="tabular text-[15px] font-semibold text-fg" data-testid={testId}>
          {value}
        </dd>
      </dl>
    </div>
  );
}

export default async function PengaturanPage() {
  const { session } = await requireAdminPage();
  const [sessions, organizers, workUnits, retention] = await Promise.all([listActiveSessions(session.accountId), listOrganizers(), listWorkUnits(), retentionOverview()]);

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em] text-fg">Pengaturan</h1>
        <p className="text-sm text-fg-muted">Preferensi tampilan, data referensi, dan pengelolaan sesi login akun administrator.</p>
      </div>

      <Card>
        <CardHeader className="flex-row items-start gap-3.5">
          <SectionIcon icon={Palette} />
          <div className="flex flex-col gap-1">
            <CardTitle>Tampilan</CardTitle>
            <CardDescription>Preferensi tema disimpan di perangkat ini saja. Dokumen PDF resmi tidak terpengaruh.</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <ThemeSelector />
        </CardContent>
      </Card>

      <Card id="unit-penyelenggara">
        <CardHeader className="flex-row items-start gap-3.5">
          <SectionIcon icon={Landmark} />
          <div className="flex flex-col gap-1">
            <CardTitle>Unit Penyelenggara</CardTitle>
            <CardDescription>
              Daftar unit yang dapat dipilih sebagai penyelenggara kegiatan. Unit nonaktif tidak muncul untuk kegiatan baru; kegiatan lama tetap utuh.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <OrganizerManager rows={organizers} />
        </CardContent>
      </Card>

      <Card id="referensi-unit-kerja">
        <CardHeader className="flex-row items-start gap-3.5">
          <SectionIcon icon={Building} />
          <div className="flex flex-col gap-1">
            <CardTitle>Referensi Unit Kerja</CardTitle>
            <CardDescription>
              Daftar unit kerja internal Setjen DPR RI untuk pilihan pada Database Pegawai. Dibentuk dari impor database pegawai setelah dikonfirmasi; unit yang masih dirujuk tidak dapat dihapus.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <WorkUnitManager rows={workUnits} />
        </CardContent>
      </Card>

      <Card id="retensi">
        <CardHeader className="flex-row items-start gap-3.5">
          <SectionIcon icon={Archive} />
          <div className="flex flex-col gap-1">
            <CardTitle>Retensi Arsip (JRA)</CardTitle>
            <CardDescription>Kebijakan retensi berdasarkan Jadwal Retensi Arsip Setjen DPR RI. Pemusnahan tidak pernah dilakukan otomatis oleh sistem.</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <RetentionPolicyCard initial={retention} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-start gap-3.5">
          <SectionIcon icon={ShieldCheck} />
          <div className="flex flex-col gap-1">
            <CardTitle>Sesi login</CardTitle>
            <CardDescription>
              Akun ini dipakai bersama, sehingga perangkat di bawah tidak dapat dikaitkan dengan orang tertentu.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat icon={MonitorSmartphone} label="Perangkat aktif" value={String(sessions.length)} testId="active-session-count" />
            <Stat icon={Timer} label="Batas tidak aktif" value="30 menit" />
            <Stat icon={Clock} label="Masa sesi maksimal" value="12 jam" />
          </div>

          <div className="relative overflow-x-auto rounded-[12px] border border-glass-line">
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">Daftar perangkat dengan sesi aktif</caption>
              <thead className="bg-surface-muted/70 text-fg-muted">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Perangkat</th>
                  <th scope="col" className="hidden px-4 py-2.5 font-medium sm:table-cell">Masuk</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Berakhir paling lambat</th>
                </tr>
              </thead>
              <tbody className="bg-surface/50">
                {sessions.map((s) => (
                  <tr key={s.sessionId} className="border-t border-glass-line transition-colors hover:bg-surface/80">
                    <td className="px-4 py-3 text-fg">
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {s.userAgentSummary ?? "Perangkat tidak dikenal"}
                        {s.sessionId === session.sessionId ? (
                          <span className="rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11.5px] font-medium text-accent-soft-fg">
                            Perangkat ini
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="tabular hidden px-4 py-3 text-fg-muted sm:table-cell">{tanggalJamWib(s.createdAt)}</td>
                    <td className="tabular px-4 py-3 text-fg-muted">{tanggalJamWib(s.absoluteExpiresAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col gap-3 rounded-[12px] border border-danger/30 bg-danger-soft/50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-[13.5px] font-medium text-fg">Keluarkan semua perangkat</p>
              <p className="text-[13px] text-fg-muted">Seluruh sesi, termasuk perangkat ini, akan diakhiri.</p>
            </div>
            <RevokeAllButton />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
