/**
 * M9.3B.2-R1 (Targeted Partial Fixture Repair — Unit) — Verifikasi murni fail-closed:
 * - `parseActivityIdArg`: mewajibkan `--id-kegiatan=<uuid>` eksak;
 * - `evaluateKitCaseFingerprint`: menerima hanya kondisi partial fixture #8 (`kitCase`) yang dikenali
 *   secara spesifik (atau prefix resumable / lengkap untuk idempotensi) dan menolak segala deviasi.
 */
import { describe, expect, it } from "vitest";
import { CloudGuardError, parseActivityIdArg } from "../../scripts/cloud/cloud-db";
import {
  evaluateKitCaseFingerprint,
  KIT_CASE_CHECKIN_LOCATION,
  KIT_CASE_FIXTURE_NAME,
  type KitCaseFingerprintSnapshot,
} from "../../scripts/lib/synthetic-seed";

const TARGET_ID = "01944000-0000-7000-8000-000000000008";

function basePartialSnapshot(): KitCaseFingerprintSnapshot {
  return {
    id: TARGET_ID,
    name: KIT_CASE_FIXTURE_NAME,
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    status: "DIPUBLIKASIKAN",
    deletedAt: null,
    location: "Ruang Sintetis",
    startDate: "2026-12-07",
    endDate: "2026-12-08",
    totalAttendanceCount: 0,
    learningSessions: [
      {
        status: "ACTIVE",
        title: "Materi Pembuka",
        localDate: "2026-12-07",
        startTime: "08:00",
        endTime: "12:00",
        teacherNames: ["Pengajar Sintetis 01"],
      },
    ],
    roster: [
      ...Array.from({ length: 6 }, (_, i) => ({
        status: "ACTIVE",
        formType: "PESERTA",
        origin: "MANUAL",
        personKind: "EXTERNAL",
        snapName: `Peserta Sintetis ${String(i + 1).padStart(2, "0")}`,
        snapNip: null,
        snapUnitName: "Instansi Fiktif",
      })),
      {
        status: "ACTIVE",
        formType: "PENGAJAR",
        origin: "MANUAL",
        personKind: "EXTERNAL",
        snapName: "Pengajar Sintetis 01",
        snapNip: null,
        snapUnitName: "Instansi Fiktif",
      },
    ],
    forms: [
      { formType: "PESERTA", enabled: true, location: null, auxWindows: [], kitVersions: [] },
      { formType: "PENGAJAR", enabled: true, location: null, auxWindows: [], kitVersions: [] },
    ],
  };
}

describe("parseActivityIdArg — validasi --id-kegiatan=<uuid>", () => {
  it("menerima UUID valid dan menolak nilai hilang/tidak valid", () => {
    expect(parseActivityIdArg(["repair-seed-fixture", `--id-kegiatan=${TARGET_ID}`])).toBe(TARGET_ID);
    expect(() => parseActivityIdArg(["repair-seed-fixture"])).toThrow(CloudGuardError);
    expect(() => parseActivityIdArg(["repair-seed-fixture", "--id-kegiatan=bukan-uuid"])).toThrow(CloudGuardError);
    expect(() => parseActivityIdArg(["repair-seed-fixture", "--id-kegiatan="])).toThrow(CloudGuardError);
  });
});

describe("evaluateKitCaseFingerprint — targeted partial fixture repair", () => {
  it("mengenali kondisi partial fixture #8 persis (setelah buildTraining) dan merencanakan tepat 7 langkah repair", () => {
    const res = evaluateKitCaseFingerprint(basePartialSnapshot(), TARGET_ID);
    expect(res.eligible).toBe(true);
    expect(res.alreadyComplete).toBe(false);
    expect(res.issues).toEqual([]);
    expect(res.missingSteps).toEqual([
      "enable_seminar_kit",
      "kit_v1",
      "kit_v2",
      "kit_v3",
      "enable_checkin",
      "checkin_location",
      "checkin_window",
    ]);
    expect(res.expectedCheckinWindow).toEqual({
      startDate: "2026-12-06",
      startTime: "14:00",
      endDate: "2026-12-07",
      endTime: "10:00",
    });
  });

  it("mendukung resume dari prefix valid di tengah repair dan idempoten saat sudah lengkap", () => {
    const mid = basePartialSnapshot();
    mid.forms.push({
      formType: "SEMINAR_KIT",
      enabled: true,
      location: null,
      auxWindows: [],
      kitVersions: [
        { versionNo: 1, items: [{ position: 1, itemId: "item-1", label: "Tas pelatihan" }] },
        {
          versionNo: 2,
          items: [
            { position: 1, itemId: "item-1", label: "Tas pelatihan" },
            { position: 2, itemId: "item-2", label: "Modul cetak" },
          ],
        },
      ],
    });
    const resMid = evaluateKitCaseFingerprint(mid, TARGET_ID);
    expect(resMid.eligible).toBe(true);
    expect(resMid.alreadyComplete).toBe(false);
    expect(resMid.missingSteps).toEqual(["kit_v3", "enable_checkin", "checkin_location", "checkin_window"]);

    // Lengkap penuh → alreadyComplete=true, 0 missingSteps
    const full = basePartialSnapshot();
    full.forms.push(
      {
        formType: "SEMINAR_KIT",
        enabled: true,
        location: null,
        auxWindows: [],
        kitVersions: [
          { versionNo: 1, items: [{ position: 1, itemId: "item-1", label: "Tas pelatihan" }] },
          {
            versionNo: 2,
            items: [
              { position: 1, itemId: "item-1", label: "Tas pelatihan" },
              { position: 2, itemId: "item-2", label: "Modul cetak" },
            ],
          },
          {
            versionNo: 3,
            items: [
              { position: 1, itemId: "item-1", label: "Tas pelatihan" },
              { position: 2, itemId: "item-2", label: "Modul cetak" },
              { position: 3, itemId: "item-3", label: "Alat tulis" },
            ],
          },
        ],
      },
      {
        formType: "CHECKIN",
        enabled: true,
        location: KIT_CASE_CHECKIN_LOCATION,
        auxWindows: [
          { status: "ACTIVE", localDate: "2026-12-06", endLocalDate: "2026-12-07", startTime: "14:00", endTime: "10:00" },
        ],
        kitVersions: [],
      },
    );
    const resFull = evaluateKitCaseFingerprint(full, TARGET_ID);
    expect(resFull.eligible).toBe(true);
    expect(resFull.alreadyComplete).toBe(true);
    expect(resFull.missingSteps).toEqual([]);
  });

  it("menolak fail-closed segala ketidaksesuaian identitas, roster, sesi, kehadiran, atau konfigurasi pendukung", () => {
    // ID berbeda
    expect(evaluateKitCaseFingerprint(basePartialSnapshot(), "01944000-0000-7000-8000-999999999999").eligible).toBe(false);

    // Nama berbeda
    const wrongName = { ...basePartialSnapshot(), name: "Kegiatan Lain" };
    expect(evaluateKitCaseFingerprint(wrongName, TARGET_ID).eligible).toBe(false);

    // Status bukan DIPUBLIKASIKAN
    const draft = { ...basePartialSnapshot(), status: "DRAF" };
    expect(evaluateKitCaseFingerprint(draft, TARGET_ID).eligible).toBe(false);

    // Sudah ada catatan kehadiran
    const withAttendance = { ...basePartialSnapshot(), totalAttendanceCount: 1 };
    expect(evaluateKitCaseFingerprint(withAttendance, TARGET_ID).eligible).toBe(false);

    // Roster tidak cocok
    const wrongRoster = basePartialSnapshot();
    wrongRoster.roster[0]!.snapName = "Nama Pegawai Asli";
    expect(evaluateKitCaseFingerprint(wrongRoster, TARGET_ID).eligible).toBe(false);

    // Sesi pembelajaran berbeda
    const wrongSession = basePartialSnapshot();
    wrongSession.learningSessions[0]!.title = "Materi Berbeda";
    expect(evaluateKitCaseFingerprint(wrongSession, TARGET_ID).eligible).toBe(false);

    // SEMINAR_KIT memiliki jendela jadwal (seharusnya kosong pada fixture ini)
    const unexpectedKitWindow = basePartialSnapshot();
    unexpectedKitWindow.forms.push({
      formType: "SEMINAR_KIT",
      enabled: true,
      location: null,
      auxWindows: [{ status: "ACTIVE", localDate: "2026-12-07", endLocalDate: "2026-12-07", startTime: "07:00", endTime: "09:00" }],
      kitVersions: [],
    });
    expect(evaluateKitCaseFingerprint(unexpectedKitWindow, TARGET_ID).eligible).toBe(false);

    // Versi kit tidak cocok label / itemId rusak
    const wrongKit = basePartialSnapshot();
    wrongKit.forms.push({
      formType: "SEMINAR_KIT",
      enabled: true,
      location: null,
      auxWindows: [],
      kitVersions: [
        { versionNo: 1, items: [{ position: 1, itemId: "item-1", label: "Tas pelatihan" }] },
        {
          versionNo: 2,
          items: [
            { position: 1, itemId: "item-berbeda", label: "Tas pelatihan" },
            { position: 2, itemId: "item-2", label: "Modul cetak" },
          ],
        },
      ],
    });
    expect(evaluateKitCaseFingerprint(wrongKit, TARGET_ID).eligible).toBe(false);

    // CHECKIN lokasi asing
    const wrongLocation = basePartialSnapshot();
    wrongLocation.forms.push({
      formType: "CHECKIN",
      enabled: true,
      location: "Wisma Lain",
      auxWindows: [],
      kitVersions: [],
    });
    expect(evaluateKitCaseFingerprint(wrongLocation, TARGET_ID).eligible).toBe(false);
  });
});
