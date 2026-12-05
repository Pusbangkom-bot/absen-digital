/**
 * Penyemai data SINTETIS E2E M4 (DB uji). Mode `seed` mencetak JSON (id & token SINTETIS) ke stdout.
 * Tanpa nama/NIP/tanda tangan asli.
 */
import { randomUUID } from "node:crypto";
import { addFromMaster, setGatePolicy } from "../../src/modules/activities";
import { createWorkUnit } from "../../src/modules/master-data";
import { db } from "../../src/shared/db";
import { administrativeSortKey, nameSortKey } from "../../src/shared/domain/administrative-sort";
import { actor, buildNonTraining, buildTraining, wipeAll } from "../support/attendance-fixtures";

async function seed() {
  await wipeAll();
  // Master internal sintetis untuk Database Pegawai (urutan kolom & hapus massal).
  const unitA = (await createWorkUnit("Biro Sintetis Alfa", actor)).id;
  const unitB = (await createWorkUnit("Biro Sintetis Beta", actor)).id;
  const persons = Array.from({ length: 60 }, (_, i) => {
    const name = `Pegawai Sintetis ${String(i + 1).padStart(2, "0")}`;
    const rank = i % 3 === 0 ? "III/a" : i % 3 === 1 ? "IX" : null;
    return {
      id: randomUUID(),
      kind: "INTERNAL" as const,
      fullName: name,
      nip: `1990010120990310${String(i).padStart(2, "0")}`,
      positionTitle: i === 0 ? "Kepala Biro Sintetis" : "Analis Sintetis",
      workUnitId: i % 2 === 0 ? unitA : unitB,
      institution: null,
      rankScheme: rank ? (rank.includes("/") ? ("PNS" as const) : ("PPPK" as const)) : null,
      rankGrade: rank,
      positionLevel: i === 0 ? ("ESELON_II" as const) : ("NON_ESELON" as const),
      source: "IMPORT" as const,
      searchText: name.toLowerCase(),
      nameSortKey: nameSortKey(name),
      sortKey: "",
    };
  });
  for (const p of persons) p.sortKey = administrativeSortKey({ id: p.id, name: p.fullName, nip: p.nip, kind: p.kind, positionTitle: p.positionTitle, positionLevel: p.positionLevel, rankGrade: p.rankGrade });
  await db().person.createMany({ data: persons });

  const training = await buildTraining({
    name: "Pelatihan Microsoft Office Lanjutan (Sintetis)",
    participants: [
      { key: "p1", name: "Peserta Simulasi A", nip: "198001012099041001", institution: "Instansi Fiktif" },
      { key: "p2", name: "Peserta Simulasi A", nip: "123456", institution: "Instansi Fiktif Lain" },
      { key: "p3", name: "Peserta Simulasi Bunga", nip: "12345678901234567890123456789012" },
      { key: "p4", name: "Peserta Simulasi Citra", nip: null },
      { key: "p5", name: "Peserta Simulasi Dimas", nip: "1234567890123456" },
    ],
    teachers: [
      { key: "g1", name: "Pengajar Simulasi A", position: "Widyaiswara Sintetis" },
      { key: "g2", name: "Pengajar Simulasi B", position: "Widyaiswara Sintetis" },
    ],
    sessions: [
      { key: "s1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Excel Lanjutan", teachers: ["g2"] },
    ],
  });
  // Dua pegawai master dipakai roster → dilindungi saat hapus massal.
  await addFromMaster(training.id, "PESERTA", [persons[3]!.id, persons[6]!.id], actor);
  // s1 dibuka untuk peserta & pengajar; s2 hanya peserta (g2 tidak terlihat di QR pengajar).
  await setGatePolicy(training.id, training.sessions.s1!, training.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
  await setGatePolicy(training.id, training.sessions.s1!, training.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
  await setGatePolicy(training.id, training.sessions.s2!, training.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);

  const upcoming = await buildTraining({
    name: "Pelatihan Belum Dibuka (Sintetis)",
    participants: [{ key: "u", name: "Peserta Menunggu" }],
    teachers: [],
    sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel Menunggu" }],
  });
  const closed = await buildTraining({
    name: "Pelatihan Ditutup (Sintetis)",
    participants: [{ key: "c", name: "Peserta Tertutup" }],
    teachers: [],
    sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel Tertutup" }],
  });
  await setGatePolicy(closed.id, closed.sessions.s!, closed.formIds.PESERTA!, { mode: "PAKSA_TUTUP" }, actor);

  const meeting = await buildNonTraining({
    name: "Rapat Koordinasi Sintetis",
    start: "2026-12-07",
    end: "2026-12-07",
    mode: "SEKALI",
    participants: [{ key: "m1", name: "Peserta Rapat Sintetis", nip: "198501012099011001" }],
    allowOther: true,
    forceOpen: true,
  });
  const draft = await buildTraining({ name: "Pelatihan Draf (Sintetis)", participants: [{ key: "d", name: "Peserta Draf" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel Draf" }], publish: false });

  process.stdout.write(
    JSON.stringify({
      training: { id: training.id, peserta: training.tokens.PESERTA, pengajar: training.tokens.PENGAJAR, sessions: training.sessions, entries: training.entries, formIds: training.formIds },
      upcoming: { id: upcoming.id, peserta: upcoming.tokens.PESERTA },
      closed: { id: closed.id, peserta: closed.tokens.PESERTA },
      meeting: { id: meeting.id, umum: meeting.tokens.UMUM, sessions: meeting.sessions, formIds: meeting.formIds },
      draft: { peserta: draft.tokens.PESERTA },
      protectedPersons: [persons[3]!.id, persons[6]!.id],
    }),
  );
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? wipeAll() : seed())
  .then(() => db().$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : "seed gagal");
    await db().$disconnect();
    process.exit(1);
  });
