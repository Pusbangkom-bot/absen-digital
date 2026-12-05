/**
 * UJI KERING impor master (closeout M2 §6). READ-ONLY: membaca berkas sumber dan MEMBACA basis data
 * untuk klasifikasi (fungsi `analyzeImport` yang sama dengan pratinjau Import Wizard) — tidak membuat
 * staging, tidak menulis audit, tidak mengubah berkas.
 *
 *   npm run master:dry-run                         → berkas .xlsx tunggal di folder "database pegawai"
 *   npm run master:dry-run -- <path.xlsx> [--external]
 *
 * PRIVASI: keluaran hanya AGREGAT. Tidak ada nama atau NIP yang dicetak. Pesan galat/konflik
 * diringkas per pola (teks berpetik & angka disamarkan). Nama unit kerja (organisasi, bukan data
 * pribadi) dicetak hanya untuk kemiripan dengan referensi yang sudah ada.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { analyzeImport } from "../src/modules/master-data/application/import-service";
import { db } from "../src/shared/db";

function pickSource(arg: string | undefined): string {
  if (arg) return path.resolve(arg);
  const dir = path.join(process.cwd(), "database pegawai");
  const files = readdirSync(dir).filter((f) => /\.xlsx$/i.test(f) && !f.startsWith("~$"));
  if (files.length !== 1) {
    throw new Error(`Folder sumber berisi ${files.length} berkas .xlsx. Tentukan berkas secara eksplisit — tidak memilih sembarangan.`);
  }
  return path.join(dir, files[0]!);
}

const count = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
const pattern = (t: string) => t.replace(/"[^"]*"/g, '"…"').replace(/\d+/g, "#");
const letters = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");

async function main() {
  const args = process.argv.slice(2);
  const kind = args.includes("--external") ? "EXTERNAL" : "INTERNAL";
  const file = pickSource(args.find((a) => !a.startsWith("--")));
  const stat = statSync(file);
  const bytes = readFileSync(file);
  const t0 = Date.now();
  const a = await analyzeImport({ kind, fileName: path.basename(file), bytes });
  const ms = Date.now() - t0;
  // Bukti read-only: berkas tidak berubah.
  const after = statSync(file);
  if (after.mtimeMs !== stat.mtimeMs || after.size !== stat.size) throw new Error("Berkas sumber berubah selama uji kering.");
  if (a.status !== "ANALYZED") {
    process.stdout.write(`${JSON.stringify({ status: a.status }, null, 2)}\n`);
    return;
  }
  const nipLen = new Map<string, number>();
  const scheme = new Map<string, number>();
  const level = new Map<string, number>();
  const messages = new Map<string, number>();
  const units = new Set<string>();
  let leadingZero = 0;
  let birthDerivable = 0;
  for (const r of a.classified) {
    const nipRaw = (r.data?.nip ?? r.raw.nip ?? "").trim();
    count(nipLen, nipRaw ? String(nipRaw.length) : "kosong");
    if (/^0/.test(nipRaw)) leadingZero++;
    if (r.data) {
      count(scheme, r.data.rankScheme ?? "TANPA_GOLONGAN");
      count(level, r.data.positionLevel);
      if (r.data.birthDate) birthDerivable++;
      if (r.data.unitKey) units.add(r.data.unitKey);
    } else count(scheme, "TIDAK_TERBACA (baris galat)");
    for (const m of r.messages) count(messages, `${m.level}: ${pattern(m.text)}`);
  }
  const dbUnits = await db().workUnit.findMany({ select: { name: true, nameKey: true, isActive: true, _count: { select: { persons: true } } } });
  const sourceLetters = new Map([...units].map((k) => [letters(k), k]));
  const unitsNotInSource = dbUnits.filter((u) => !units.has(u.nameKey));
  const similar = unitsNotInSource.filter((u) => sourceLetters.has(letters(u.name)));
  const persons = await db().person.groupBy({ by: ["kind", "source", "status"], _count: { _all: true } });
  const sorted = (m: Map<string, number>) => Object.fromEntries([...m].sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  process.stdout.write(
    JSON.stringify(
      {
        berkas: { nama: path.basename(file), ukuranByte: stat.size, diubah: stat.mtime.toISOString(), sha256Awal: createHash("sha256").update(bytes).digest("hex").slice(0, 16), sheet: a.sheetName },
        jenis: kind,
        barisSumber: a.classified.length,
        barisKosongDiabaikan: a.columnMapping.blankRows,
        pemetaan: Object.fromEntries(Object.entries(a.columnMapping.fields).map(([f, v]) => [f, `${v.letter}:${v.header}`])),
        kolomDiabaikan: a.columnMapping.ignored.map((c) => `${c.letter}:${c.header}`),
        kategori: a.counts,
        unitKerja: {
          dalamBerkas: units.size,
          sudahAdaDiReferensi: [...units].filter((k) => dbUnits.some((u) => u.nameKey === k)).length,
          baruPerluKonfirmasi: a.newUnits.length,
          referensiDbTidakAdaDiBerkas: unitsNotInSource.map((u) => ({ nama: u.name, aktif: u.isActive, dipakai: u._count.persons })),
          miripDenganUnitBerkas_bedaTandaBaca: similar.map((u) => u.name),
        },
        distribusiPanjangNip: sorted(nipLen),
        nipDenganNolDiDepan: leadingZero,
        tanggalLahirDapatDiturunkan: birthDerivable,
        skemaGolongan: sorted(scheme),
        tingkatJabatan: sorted(level),
        polaPesan: sorted(messages),
        masterSaatIni: persons.map((p) => ({ jenis: p.kind, sumber: p.source, status: p.status, jumlah: p._count._all })),
        waktuAnalisisMs: ms,
      },
      null,
      2,
    ) + "\n",
  );
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Uji kering gagal.");
    process.exitCode = 1;
  })
  .finally(() => db().$disconnect());
