/**
 * PoC PDF M1: membuat 6 sampel PDF data sintetis via server-side Chromium (Playwright).
 * Keluaran: var/test-artifacts/pdf/m1-poc/  (gitignored)
 *   npm run pdf:poc
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { SYNTHETIC_NOTICE, buildPesertaPelatihan, generatePocPdf, type PocVariant } from "@/modules/documents";
import { loadKop } from "@/modules/documents/infrastructure/assets";
import { closeRenderer, renderPdf } from "@/modules/documents/infrastructure/chromium-renderer";
import { renderDocumentHtml } from "@/modules/documents/infrastructure/html-template";
import { syntheticRoster } from "@/modules/documents/poc/fixtures";
import { generateSignatureBank } from "@/modules/documents/poc/signatures";

const OUT_DIR = path.join(process.cwd(), "var", "test-artifacts", "pdf", "m1-poc");

async function main() {
  await mkdir(path.join(OUT_DIR, "html"), { recursive: true });
  const variants: PocVariant[] = ["peserta", "pengajar", "nonpelatihan"];
  const orientations = ["portrait", "landscape"] as const;
  const metrics: unknown[] = [];
  for (const v of variants) {
    for (const o of orientations) {
      const rssBefore = process.memoryUsage().rss;
      const out = await generatePocPdf(v, o);
      const file = path.join(OUT_DIR, out.fileName);
      await writeFile(file, out.pdf);
      await writeFile(path.join(OUT_DIR, "html", out.fileName.replace(/\.pdf$/, ".html")), out.html, "utf8");
      const entry = {
        variant: v,
        orientation: o,
        file: path.relative(process.cwd(), file).replace(/\\/g, "/"),
        bytes: out.pdf.length,
        sections: out.meta.sections,
        rows: out.model.sections.map((s) => s.rows.length),
        renderMs: out.meta.durationMs,
        nodeRssMb: Math.round(process.memoryUsage().rss / 1048576),
        nodeRssDeltaMb: Math.round((process.memoryUsage().rss - rssBefore) / 1048576),
        chromium: out.meta.browserVersion,
        kopSha256: out.meta.kopSha256,
      };
      metrics.push(entry);
      console.warn(`✔ ${entry.file}  ${entry.bytes} B  ${entry.renderMs} ms  bagian=${entry.sections}`);
    }
  }
  // Uji beban (bukan sampel wajib): 300 peserta × 1 sesi, portrait — mengukur waktu & memori render.
  const sig = await generateSignatureBank();
  const roster = syntheticRoster("beban", 300);
  const loadModel = buildPesertaPelatihan(
    {
      activityName: "Pelatihan Uji Beban Render",
      organizer: "Unit Penyelenggara Uji (Data Sintetis)",
      sessions: [{ id: "b1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Sesi Uji Beban" }],
      participants: roster,
      teachers: [],
      assignments: [],
      participantRecords: roster.map((p, i) => ({ sessionId: "b1", personId: p.id, signaturePng: sig.normal[i % sig.normal.length]! })),
      teacherRecords: [],
    },
    "portrait",
  );
  const kop = await loadKop();
  const loadHtml = renderDocumentHtml(loadModel, { kopPng: kop.bytes }, { documentTitle: "Uji beban — data sintetis" });
  const rss0 = process.memoryUsage().rss;
  const load = await renderPdf(loadHtml, { orientation: "portrait", testMarker: SYNTHETIC_NOTICE });
  const loadFile = path.join(OUT_DIR, "beban", "UJI_beban-300-peserta_A4-Portrait.pdf");
  await mkdir(path.dirname(loadFile), { recursive: true });
  await writeFile(loadFile, load.pdf);
  const pages = (load.pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
  const loadMetric = { rows: 300, pages, bytes: load.pdf.length, renderMs: load.durationMs, nodeRssDeltaMb: Math.round((process.memoryUsage().rss - rss0) / 1048576), file: path.relative(process.cwd(), loadFile).replace(/\\/g, "/") };
  console.warn(`✔ beban 300 peserta: ${pages} halaman, ${load.durationMs} ms, ${load.pdf.length} B`);

  await writeFile(
    path.join(OUT_DIR, "poc-metrics.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), node: process.version, metrics, load: loadMetric }, null, 2),
  );
  await closeRenderer();
}

main().catch(async (err) => {
  console.error(err);
  await closeRenderer();
  process.exit(1);
});
