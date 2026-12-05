/**
 * Uji saja: bawa kegiatan ke status FINAL secara SAH terhadap pagar DB M7 (FINAL wajib bersama versi arsip) tanpa
 * menonaktifkan trigger — job SUCCEEDED + versi arsip sintetis minimal (2 PDF placeholder). Dipakai oleh uji M3–M6.1
 * yang menguji "kegiatan final menolak perubahan" (sebelum M7 diset langsung di DB). Bukan untuk uji arsip M7.
 */
import { createHash, randomUUID } from "node:crypto";
import { db } from "../../src/shared/db";

export async function forceFinalForTest(activityId: string): Promise<void> {
  const jobId = randomUUID();
  const versionId = randomUUID();
  const pdf = Buffer.from("%PDF-1.7\n% uji sintetis\n%%EOF\n");
  const sha = createHash("sha256").update(pdf).digest("hex");
  await db().$transaction(async (tx) => {
    await tx.finalizationJob.create({ data: { id: jobId, activityId, requestKey: randomUUID(), reason: "Fixture uji final", sourceFingerprint: "fixture", docsTotal: 2, docsDone: 2, status: "VERIFYING" } });
    await tx.documentArchiveVersion.create({ data: { id: versionId, activityId, versionNo: 1, jobId, finalizedAt: new Date(), reason: "Fixture uji final", snapshotAt: new Date(), sourceFingerprint: "fixture", docCount: 2, manifest: { fixture: true }, manifestSha256: sha } });
    for (const orientation of ["portrait", "landscape"]) {
      const id = randomUUID();
      await tx.documentArchive.create({ data: { id, versionId, activityId, kind: "UMUM", orientation, sha256: sha, byteSize: pdf.length, pageCount: 1, rowCount: 0, signatureCount: 0 } });
      await tx.documentArchiveBlob.create({ data: { archiveId: id, pdf } });
    }
    await tx.finalizationJob.update({ where: { id: jobId }, data: { status: "SUCCEEDED", archiveVersionId: versionId, finishedAt: new Date() } });
    await tx.activity.update({ where: { id: activityId }, data: { status: "FINAL", finalVersionNo: 1 } });
  });
}
