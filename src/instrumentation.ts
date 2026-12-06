/**
 * Hook start server Next (sekali per proses, sebelum melayani permintaan).
 * M8 (RSK-82): STARTUP PREFLIGHT lebih dulu — konfigurasi, konektivitas DB, status migrasi, dan struktur wajib.
 * Gagal → pesan Bahasa Indonesia yang jelas + keluar dengan kode ≠ 0 (fail-closed); pelaksana job finalisasi
 * TIDAK dijalankan sehingga tidak ada galat polling berulang. Tidak ada migrasi/reset otomatis.
 * M6.1 (RSK-71): menyiapkan kop PDF lebih awal. M7: pelaksana job finalisasi persisten.
 * M9.3 (cloud/serverless): preflight gagal → DITOLAK (lempar galat, permintaan gagal tertutup) tanpa `process.exit`
 * yang mematikan runtime; kop tidak dipanaskan & runner finalisasi tidak pernah berjalan di fungsi (PDF di worker).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { deployTarget, finalizationRunnerEnabled, pdfEngine, startupFailureAction } = await import("@/shared/config/deploy-target");
  const { runStartupPreflight, failClosed } = await import("@/shared/startup/preflight");
  const { logger } = await import("@/shared/logging/logger");
  // M9.3B.2: cloud → kueri preflight lewat pool aplikasi (tanpa handshake koneksi tambahan per cold start).
  const pre = await runStartupPreflight(deployTarget() === "cloud" ? { appDb: true } : {});
  if (!pre.ok) {
    logger.error("startup.preflight.failed", { problems: pre.problems.map((p) => p.code), applied: pre.applied, expected: pre.expected, target: deployTarget() });
    if (startupFailureAction() === "exit") failClosed(pre);
    throw new Error("Pemeriksaan awal gagal — permintaan ditolak (lihat log startup.preflight.failed).");
  }
  logger.info("startup.preflight.ok", { applied: pre.applied, expected: pre.expected, target: deployTarget() });
  if (deployTarget() === "local" && (pdfEngine() === "local" || pdfEngine() === "browser-print")) {
    const { warmDocumentAssets } = await import("@/modules/documents");
    await warmDocumentAssets();
  }
  if (finalizationRunnerEnabled()) {
    const { startFinalizationRunner } = await import("@/modules/archive");
    startFinalizationRunner();
  }
}
