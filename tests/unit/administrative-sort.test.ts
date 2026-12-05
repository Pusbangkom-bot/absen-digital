/** Administrative Sorting Engine (DEC-047, DEC-091–093) — data SINTETIS. */
import { describe, expect, it } from "vitest";
import {
  administrativeSortKey,
  compareAdministrative,
  nameSortKey,
  sortAdministrative,
  type SortablePerson,
} from "@/shared/domain/administrative-sort";
import { synthNip } from "../support/xlsx-fixtures";

const ids = (list: SortablePerson[]) => list.map((p) => p.id);
let seed = 7;
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
function shuffle<T>(a: T[]): T[] {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [x[i], x[j]] = [x[j]!, x[i]!];
  }
  return x;
}

describe("kunci nama setara kolasi ICU 'id' (sensitivity base)", () => {
  it("urutan kunci sama dengan Intl.Collator pada 5.000 pasangan acak", () => {
    const collator = new Intl.Collator("id", { sensitivity: "base" });
    const alphabet = "aAbBcdeéÉfgiIoOuz .,-'()0129";
    const rand = () => Array.from({ length: 1 + rnd(9) }, () => alphabet[rnd(alphabet.length)]).join("");
    let compared = 0;
    for (let i = 0; i < 5000; i++) {
      const a = rand();
      const b = rand();
      const expected = Math.sign(collator.compare(a.replace(/\s+/g, " ").trim(), b.replace(/\s+/g, " ").trim()));
      const ka = nameSortKey(a);
      const kb = nameSortKey(b);
      const actual = ka < kb ? -1 : ka > kb ? 1 : 0;
      expect(actual, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(expected);
      compared++;
    }
    expect(compared).toBe(5000);
  });
});

describe("hierarki administratif (Opsi A)", () => {
  const people: SortablePerson[] = [
    { id: "f1", name: "Fungsional Ahli Utama", nip: synthNip("1960-01-01", 1), positionLevel: "NON_ESELON", rankGrade: "IV/e" },
    { id: "e4", name: "Kasubbag", nip: synthNip("1990-01-01", 2), positionLevel: "ESELON_IV", rankGrade: "III/b" },
    { id: "e1", name: "Pejabat Eselon I", nip: synthNip("1970-01-01", 3), positionLevel: "ESELON_I", rankGrade: "IV/c" },
    { id: "e3", name: "Kabag", nip: synthNip("1980-01-01", 4), positionLevel: "ESELON_III", rankGrade: "IV/a" },
    { id: "e2", name: "Karo", nip: synthNip("1975-01-01", 5), positionLevel: "ESELON_II", rankGrade: "IV/b" },
  ];
  it("Eselon I → II → III → IV → Non-Eselon; fungsional tidak setara struktural meski golongan lebih tinggi", () => {
    expect(ids(sortAdministrative(shuffle(people)))).toEqual(["e1", "e2", "e3", "e4", "f1"]);
  });
  it("dalam tingkat sama: golongan tertinggi → tertua → nama A–Z → id", () => {
    const list: SortablePerson[] = [
      { id: "c", name: "Citra", nip: synthNip("1980-05-05", 1), rankGrade: "III/c" },
      { id: "a", name: "Andi", nip: synthNip("1980-05-05", 2), rankGrade: "III/c" },
      { id: "o", name: "Zulkifli", nip: synthNip("1970-02-02", 3), rankGrade: "III/c" },
      { id: "h", name: "Yanti", nip: synthNip("1999-09-09", 4), rankGrade: "IV/a" },
      { id: "u", name: "Andi", nip: null, rankGrade: "III/c" },
      { id: "t", name: "Andi", nip: null, rankGrade: "III/c" },
      { id: "n", name: "Budi", nip: null, rankGrade: null },
    ];
    expect(ids(sortAdministrative(shuffle(list)))).toEqual(["h", "o", "a", "c", "t", "u", "n"]);
  });
  it("deterministik: input diacak menghasilkan urutan identik", () => {
    const list = Array.from({ length: 300 }, (_, i) => ({
      id: `p${String(i).padStart(3, "0")}`,
      name: `Nama ${rnd(30)}`,
      nip: rnd(5) === 0 ? null : synthNip(`19${60 + rnd(40)}-0${1 + rnd(9)}-1${rnd(9)}`, i % 1000),
      positionLevel: (["ESELON_I", "ESELON_II", "ESELON_III", "ESELON_IV", "NON_ESELON", null] as const)[rnd(6)],
      rankGrade: ["IV/c", "III/a", "II/b", "IX", "V", null][rnd(6)] ?? null,
    }));
    const a = ids(sortAdministrative(list));
    for (let k = 0; k < 5; k++) expect(ids(sortAdministrative(shuffle(list)))).toEqual(a);
    // komparator == urutan kunci (setara ORDER BY sort_key COLLATE "C", id di PostgreSQL)
    const byKey = [...list].sort((x, y) => {
      const kx = administrativeSortKey(x);
      const ky = administrativeSortKey(y);
      return kx < ky ? -1 : kx > ky ? 1 : x.id < y.id ? -1 : 1;
    });
    expect(ids(byKey)).toEqual(a);
    expect(ids([...list].sort(compareAdministrative))).toEqual(a);
  });
});

describe("PNS vs PPPK (DEC-092, DEC-101 / OD-26 dikunci)", () => {
  const list: SortablePerson[] = [
    { id: "pppk-v", name: "A", nip: null, rankGrade: "V" },
    { id: "none", name: "B", nip: null, rankGrade: null },
    { id: "pns-ia", name: "C", nip: null, rankGrade: "I/a" },
    { id: "pppk-ix", name: "D", nip: null, rankGrade: "IX" },
    { id: "pns-iiia", name: "E", nip: null, rankGrade: "III/a" },
    { id: "pppk-xvii", name: "F", nip: null, rankGrade: "XVII" },
  ];
  it("PNS tertinggi→terendah, lalu PPPK tertinggi→terendah, lalu tanpa golongan", () => {
    expect(ids(sortAdministrative(shuffle(list)))).toEqual(["pns-iiia", "pns-ia", "pppk-xvii", "pppk-ix", "pppk-v", "none"]);
  });
  it("tidak ada penyetaraan: PPPK tertinggi (XVII) tetap setelah PNS terendah (I/a)", () => {
    const k = (g: string) => administrativeSortKey({ id: "x", name: "Sama", nip: null, rankGrade: g });
    expect(k("IX")).not.toBe(k("III/a"));
    expect(k("XVII") > k("I/a")).toBe(true);
  });
  it("PNS/PPPK hanya membedakan DALAM tingkat jabatan yang sama — tingkat jabatan tetap lebih dulu", () => {
    const l: SortablePerson[] = [
      { id: "pns-non", name: "A", nip: null, positionLevel: "NON_ESELON", rankGrade: "IV/e" },
      { id: "pppk-e4", name: "B", nip: null, positionLevel: "ESELON_IV", rankGrade: "IX" },
    ];
    expect(ids(sortAdministrative(l))).toEqual(["pppk-e4", "pns-non"]);
  });
});

describe("prompt closeout §5 — matriks keputusan lengkap (DEC-101/102/105/106)", () => {
  // NIP sintetis: 18 digit berstruktur (usia diketahui) dan non-18 (usia TIDAK diketahui).
  const n18 = (birth: string, seq: number) => synthNip(birth, seq);
  const people: SortablePerson[] = [
    { id: "kbk", kind: "INTERNAL", name: "Zaenal Kepala", nip: n18("1975-01-01", 1), positionTitle: "Kepala Badan Keahlian", positionLevel: "ESELON_I", rankGrade: "IV/d" },
    { id: "dep", kind: "INTERNAL", name: "Ahmad Deputi", nip: n18("1970-01-01", 2), positionTitle: "Deputi Bidang Contoh", positionLevel: "ESELON_I", rankGrade: "IV/e" },
    { id: "e2", kind: "INTERNAL", name: "Karo", nip: n18("1972-01-01", 3), positionLevel: "ESELON_II", rankGrade: "IV/c" },
    { id: "e3", kind: "INTERNAL", name: "Kabag", nip: n18("1980-01-01", 4), positionLevel: "ESELON_III", rankGrade: "IV/a" },
    { id: "e4", kind: "INTERNAL", name: "Kasubbag", nip: n18("1985-01-01", 5), positionLevel: "ESELON_IV", rankGrade: "III/d" },
    // Non-Eselon: PNS dulu (gol. tertinggi → tertua → nama), lalu PPPK (gol. tertinggi → tertua → nama), lalu tanpa golongan.
    { id: "pns-iiid-tua", kind: "INTERNAL", name: "Budi", nip: n18("1966-06-06", 6), rankGrade: "III/d" },
    { id: "pns-iiid-muda", kind: "INTERNAL", name: "Anton", nip: n18("1991-01-01", 7), rankGrade: "III/d" },
    { id: "pns-iiid-nip8", kind: "INTERNAL", name: "Aan", nip: "19660606", rankGrade: "III/d" }, // usia tak diketahui → setelah yang diketahui
    { id: "pns-iiid-nip8b", kind: "INTERNAL", name: "Abdul", nip: "196606061", rankGrade: "III/d" },
    { id: "pns-iib", kind: "INTERNAL", name: "Cici", nip: n18("1960-01-01", 8), rankGrade: "II/b" },
    { id: "pppk-ix", kind: "INTERNAL", name: "Dodi", nip: n18("1995-01-01", 9), rankGrade: "IX" },
    { id: "pppk-v-tua", kind: "INTERNAL", name: "Euis", nip: n18("1970-01-01", 10), rankGrade: "V" },
    { id: "pppk-v-muda", kind: "INTERNAL", name: "Fajar", nip: n18("1999-01-01", 11), rankGrade: "V" },
    { id: "pppk-iii", kind: "INTERNAL", name: "Gina", nip: n18("1960-01-01", 12), rankGrade: "III" }, // III tanpa huruf = PPPK (OD-30)
    { id: "tanpa-gol", kind: "INTERNAL", name: "Hadi", nip: null, rankGrade: null },
    // Eksternal lengkap dengan NIP 14 digit ikut hierarki yang sama (DEC-093 + DEC-106).
    { id: "ext-lengkap-nip14", kind: "EXTERNAL", name: "Indra Eksternal", nip: "19800101200901", positionTitle: "Analis", rankGrade: "IV/b" },
    // Eksternal tidak lengkap → paling akhir, nama A–Z.
    { id: "ext-z", kind: "EXTERNAL", name: "Zahra", nip: null, positionTitle: "Narasumber", rankGrade: null },
    { id: "ext-a", kind: "EXTERNAL", name: "Ayu", nip: "12345", positionTitle: "Narasumber", rankGrade: "IV/a" }, // NIP tidak valid (5 digit) → tidak lengkap
  ];
  const expected = [
    "dep", "kbk", // Eselon I: IV/e sebelum IV/d
    "e2", "e3", "e4",
    "ext-lengkap-nip14", // Non-Eselon, PNS IV/b (usia tak diketahui, tapi golongan tertinggi)
    "pns-iiid-tua", "pns-iiid-muda", "pns-iiid-nip8", "pns-iiid-nip8b", // III/d: tua → muda → (usia tak diketahui: nama A–Z)
    "pns-iib",
    "pppk-ix", "pppk-v-tua", "pppk-v-muda", "pppk-iii",
    "tanpa-gol",
    "ext-a", "ext-z",
  ];
  it("urutan sesuai hierarki: Eselon I…IV → Non-Eselon → eksternal tidak lengkap", () => {
    for (let k = 0; k < 5; k++) expect(ids(sortAdministrative(shuffle(people)))).toEqual(expected);
  });
  it("Kepala Badan Keahlian (Eselon I) mendahului seluruh Eselon II", () => {
    const sorted = ids(sortAdministrative(people));
    expect(sorted.indexOf("kbk")).toBeLessThan(sorted.indexOf("e2"));
  });
  it("NIP non-18 digit tidak menghasilkan usia; fallback stabil nama → id", () => {
    const a: SortablePerson = { id: "id-2", name: "Sama", nip: "19700101", rankGrade: "III/a" };
    const b: SortablePerson = { id: "id-1", name: "Sama", nip: "1970010120", rankGrade: "III/a" };
    expect(ids(sortAdministrative([a, b]))).toEqual(["id-1", "id-2"]);
    expect(administrativeSortKey(a).split("|")[3]).toBe("99999999");
  });
  it("eksternal dengan NIP valid non-18 + golongan + jabatan = lengkap; NIP < 6 digit = tidak lengkap", () => {
    expect(administrativeSortKey(people.find((p) => p.id === "ext-lengkap-nip14")!).startsWith("0|")).toBe(true);
    expect(administrativeSortKey(people.find((p) => p.id === "ext-a")!).startsWith("1|")).toBe(true);
  });
});

describe("eksternal (DEC-093)", () => {
  const nipX = synthNip("1965-03-03", 9);
  const list: SortablePerson[] = [
    { id: "int-staf", kind: "INTERNAL", name: "Internal Staf", nip: synthNip("1990-01-01", 1), positionTitle: "Analis", positionLevel: "NON_ESELON", rankGrade: "III/a" },
    { id: "ext-lengkap", kind: "EXTERNAL", name: "Eksternal Lengkap", nip: nipX, positionTitle: "Kepala Biro Contoh", positionLevel: "ESELON_II", rankGrade: "IV/c" },
    { id: "int-e2", kind: "INTERNAL", name: "Internal Karo", nip: synthNip("1970-01-01", 2), positionTitle: "Kepala Biro", positionLevel: "ESELON_II", rankGrade: "IV/b" },
    { id: "ext-zaki", kind: "EXTERNAL", name: "Zaki Narasumber", nip: null, positionTitle: "Konsultan", rankGrade: null },
    { id: "ext-ani", kind: "EXTERNAL", name: "Ani Narasumber", nip: null, positionTitle: "Dosen", rankGrade: "IV/a" },
    { id: "ext-tanpa-gol", kind: "EXTERNAL", name: "Budi Tanpa Golongan", nip: synthNip("1960-01-01", 3), positionTitle: "Peneliti", positionLevel: "ESELON_I", rankGrade: null },
    { id: "int-tanpa-nip", kind: "INTERNAL", name: "Internal Tanpa NIP", nip: null, positionTitle: "Pramubakti", rankGrade: null },
  ];
  const sorted = ids(sortAdministrative(shuffle(list)));
  it("eksternal lengkap ikut komparator yang sama dengan internal (tidak otomatis di bawah)", () => {
    expect(sorted.indexOf("ext-lengkap")).toBeLessThan(sorted.indexOf("int-staf"));
    expect(sorted.slice(0, 2)).toEqual(["ext-lengkap", "int-e2"]);
  });
  it("eksternal tidak lengkap (tanpa NIP / golongan) setelah semua kelompok lengkap, urut nama A–Z", () => {
    expect(sorted.slice(-3)).toEqual(["ext-ani", "ext-tanpa-gol", "ext-zaki"]);
  });
  it("internal tanpa NIP tetap di kelompok utama (aturan kelengkapan hanya untuk eksternal)", () => {
    expect(sorted.indexOf("int-tanpa-nip")).toBeLessThan(sorted.indexOf("ext-ani"));
  });
});
