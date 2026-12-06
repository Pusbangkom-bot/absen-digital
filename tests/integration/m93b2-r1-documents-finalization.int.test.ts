/**
 * M9.3B.2-R1 (WP-3B) — Verifikasi eksplisit UAT-06, UAT-07, UAT-08 & kontrak `PDF_ENGINE=unavailable`.
 * Menguji seluruh endpoint baca Dokumen, Arsip, dan Finalisasi tetap HTTP 200 di mode `PDF_ENGINE=unavailable`
 * tanpa memuat Playwright, sementara aksi render/finalisasi/unduh arsip tetap gagal-tertutup HTTP 503.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as activityArchiveListGET } from "@/app/api/admin/activities/[id]/arsip/route";
import { GET as activityArchiveDownloadGET } from "@/app/api/admin/activities/[id]/arsip/[archiveId]/route";
import { GET as activityDocumentsGET, POST as activityDocumentsPOST } from "@/app/api/admin/activities/[id]/documents/route";
import { GET as activityFinalizationGET, POST as activityFinalizationPOST } from "@/app/api/admin/activities/[id]/finalisasi/route";
import { GET as archiveCenterGET } from "@/app/api/admin/arsip/route";
import { GET as documentCenterGET } from "@/app/api/admin/documents/route";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { db } from "@/shared/db";
import { buildTraining, wipeAll } from "../support/attendance-fixtures";

const USER = "admin_uji_r1_doc";
const PASS = `uji-${randomUUID()}-Sintetis`;
const BASE = process.env.APP_BASE_URL ?? "http://localhost:3100";
const KEYS = ["PDF_ENGINE", "ABSEN_DEPLOY_TARGET", "ABSEN_CLIENT_IP_HEADER"] as const;

let saved: Record<string, string | undefined> = {};
let authToken = "";
let csrf = "";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

function authedReq(url: string, init: RequestInit & { auth?: boolean; csrfOverride?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.auth !== false) headers.set("cookie", `${sessionCookieName()}=${encodeURIComponent(authToken)}`);
  if (init.csrfOverride !== null) headers.set("x-csrf-token", init.csrfOverride ?? csrf);
  headers.set("origin", new URL(BASE).origin);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Request(new URL(url, BASE), { ...init, headers });
}

beforeEach(async () => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await setAdminCredentials(USER, PASS);
  const res = await login({ username: USER, password: PASS }, { ip: "10.9.3.2", userAgent: "vitest-r1", requestId: "r1-doc" });
  authToken = res.token;
  csrf = csrfTokenFor(authToken);
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

afterAll(async () => {
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await wipeAll();
  await db().$disconnect();
});

describe("WP-3B — UAT-06, UAT-07, UAT-08 pada mode cloud PDF_ENGINE=unavailable", () => {
  it("semua endpoint baca Dokumen, Arsip, dan Finalisasi mengembalikan HTTP 200 yang konsisten; tanpa sesi tetap 401", async () => {
    process.env.PDF_ENGINE = "unavailable";
    const built = await buildTraining({
      name: "Pelatihan Verifikasi Dokumen R1 (Sintetis)",
      start: wib(-1),
      end: wib(-1),
      participants: [{ key: "p1", name: "Peserta Dokumen R1" }],
      teachers: [{ key: "g1", name: "Pengajar Dokumen R1" }],
      sessions: [{ key: "s1", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel Dokumen R1", teachers: ["g1"] }],
    });
    const ctx = { params: Promise.resolve({ id: built.id }) };

    // UAT-08: Pusat Dokumen & Pusat Arsip
    expect((await documentCenterGET(authedReq("/api/admin/documents", { auth: false }))).status).toBe(401);
    const docCenter = await documentCenterGET(authedReq("/api/admin/documents"));
    expect(docCenter.status).toBe(200);
    const docCenterJson = (await docCenter.json()) as { items: Array<{ id: string }> };
    expect(docCenterJson.items.some((x) => x.id === built.id)).toBe(true);

    expect((await archiveCenterGET(authedReq("/api/admin/arsip", { auth: false }))).status).toBe(401);
    const arcCenter = await archiveCenterGET(authedReq("/api/admin/arsip"));
    expect(arcCenter.status).toBe(200);
    const arcCenterJson = (await arcCenter.json()) as { items: unknown[] };
    expect(Array.isArray(arcCenterJson.items)).toBe(true);

    // UAT-06: Workspace Ringkasan → panel finalisasi
    expect((await activityFinalizationGET(authedReq(`/api/admin/activities/${built.id}/finalisasi`, { auth: false }), ctx)).status).toBe(401);
    const finRes = await activityFinalizationGET(authedReq(`/api/admin/activities/${built.id}/finalisasi`), ctx);
    expect(finRes.status).toBe(200);
    const finJson = (await finRes.json()) as { readiness: { status: string }; job: unknown };
    expect(finJson.readiness.status).toBe("DIPUBLIKASIKAN");
    expect(finJson.job).toBeNull();

    // UAT-07: Workspace tab Dokumen & daftar versi arsip kegiatan
    expect((await activityDocumentsGET(authedReq(`/api/admin/activities/${built.id}/documents`, { auth: false }), ctx)).status).toBe(401);
    const actDocs = await activityDocumentsGET(authedReq(`/api/admin/activities/${built.id}/documents`), ctx);
    expect(actDocs.status).toBe(200);
    const actDocsJson = (await actDocs.json()) as { activity: { id: string }; items: Array<{ kind: string }> };
    expect(actDocsJson.activity.id).toBe(built.id);
    expect(actDocsJson.items.length).toBeGreaterThan(0);

    const actArsip = await activityArchiveListGET(authedReq(`/api/admin/activities/${built.id}/arsip`), ctx);
    expect(actArsip.status).toBe(200);
    const actArsipJson = (await actArsip.json()) as { versions: unknown[] };
    expect(Array.isArray(actArsipJson.versions)).toBe(true);
  });

  it("aksi render PDF, finalisasi, dan unduh arsip tetap gagal-tertutup HTTP 503 tanpa PDF/job/arsip palsu; CSRF tidak valid → 403", async () => {
    process.env.PDF_ENGINE = "unavailable";
    const built = await buildTraining({
      name: "Pelatihan Kontrak 503 R1 (Sintetis)",
      start: wib(-1),
      end: wib(-1),
      participants: [{ key: "p1", name: "Peserta 503 R1" }],
      teachers: [{ key: "g1", name: "Pengajar 503 R1" }],
      sessions: [{ key: "s1", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel 503 R1", teachers: ["g1"] }],
    });
    const ctx = { params: Promise.resolve({ id: built.id }) };

    // CSRF tidak valid ditolak 403 sebelum mencapai mesin PDF
    const badCsrf = await activityDocumentsPOST(
      authedReq(`/api/admin/activities/${built.id}/documents`, {
        method: "POST",
        csrfOverride: "csrf-tidak-sah",
        body: JSON.stringify({ kind: "PESERTA", orientation: "portrait" }),
      }),
      ctx,
    );
    expect(badCsrf.status).toBe(403);

    // Render PDF dinamis → 503 PDF_ENGINE_UNAVAILABLE
    const dynPdf = await activityDocumentsPOST(
      authedReq(`/api/admin/activities/${built.id}/documents`, {
        method: "POST",
        body: JSON.stringify({ kind: "PESERTA", orientation: "portrait" }),
      }),
      ctx,
    );
    expect(dynPdf.status).toBe(503);
    expect(((await dynPdf.json()) as { error?: { code?: string } }).error?.code).toBe("PDF_ENGINE_UNAVAILABLE");

    // Finalisasi → 503 PDF_ENGINE_UNAVAILABLE, tanpa job atau perubahan status kegiatan
    const finPost = await activityFinalizationPOST(
      authedReq(`/api/admin/activities/${built.id}/finalisasi`, {
        method: "POST",
        body: JSON.stringify({ action: "finalize", version: 1, reason: "Uji kontrak 503 R1", confirm: "FINAL", requestKey: randomUUID() }),
      }),
      ctx,
    );
    expect(finPost.status).toBe(503);
    expect(((await finPost.json()) as { error?: { code?: string } }).error?.code).toBe("PDF_ENGINE_UNAVAILABLE");
    expect(await db().finalizationJob.count({ where: { activityId: built.id } })).toBe(0);
    expect((await db().activity.findUniqueOrThrow({ where: { id: built.id } })).status).toBe("DIPUBLIKASIKAN");

    // Unduh arsip → 503 PDF_ENGINE_UNAVAILABLE
    const arcDl = await activityArchiveDownloadGET(
      authedReq(`/api/admin/activities/${built.id}/arsip/${randomUUID()}`, { method: "GET" }),
      { params: Promise.resolve({ id: built.id, archiveId: randomUUID() }) },
    );
    expect(arcDl.status).toBe(503);
    expect(((await arcDl.json()) as { error?: { code?: string } }).error?.code).toBe("PDF_ENGINE_UNAVAILABLE");
  });
});
