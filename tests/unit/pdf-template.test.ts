import { describe, expect, it } from "vitest";
import { escapeHtml, pngDataUri, renderDocumentHtml } from "@/modules/documents/infrastructure/html-template";
import { PESERTA_COLUMNS } from "@/modules/documents";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("template PDF — keamanan & struktur (AC-23 bagian PDF, docs/07 §9)", () => {
  const xss = ['<img src=x onerror=alert(1)>', "</td><script>alert(1)</script>", "<style>body{display:none}</style>", '"quoted" & \'single\''];

  it("semua nilai data di-escape", () => {
    for (const s of xss) expect(escapeHtml(s)).not.toMatch(/[<>"']/);
  });

  it("dokumen hasil render tidak memuat tag aktif dari data", () => {
    const html = renderDocumentHtml(
      {
        variant: "PESERTA_PELATIHAN",
        orientation: "portrait",
        sections: [
          {
            key: "s1",
            identity: [{ label: "Nama Kegiatan", value: xss[1]! }],
            columns: PESERTA_COLUMNS,
            rows: [{ no: 1, cells: { nama: xss[0]!, nip: "197001012099011001", jabatan: xss[2]!, unit: xss[3]! } }],
          },
        ],
      },
      { kopPng: PNG },
      { documentTitle: "Uji <b>" },
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html.match(/<style>/g)).toHaveLength(1); // hanya stylesheet template
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("@page { size: A4 portrait; margin: 15mm; }");
    expect(html).toContain("<h1 class=\"title\">DAFTAR HADIR</h1>");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain('class="c nowrap">197001012099011001<');
  });

  it("label 'Hari & Tanggal' (DEC-080) di-escape dan tetap satu sel label", () => {
    const html = renderDocumentHtml(
      {
        variant: "PESERTA_PELATIHAN",
        orientation: "portrait",
        sections: [
          {
            key: "s1",
            identity: [{ label: "Hari & Tanggal", value: "Senin, 7 Desember 2026" }],
            columns: PESERTA_COLUMNS,
            rows: [],
          },
        ],
      },
      { kopPng: PNG },
      { documentTitle: "Uji" },
    );
    expect(html).toContain('<td class="label">Hari &amp; Tanggal</td>');
    expect(html).not.toContain("Hari, Tanggal");
  });

  it("bagian tanpa baris dicetak dengan 'Belum ada data' (default sementara OD-09k)", () => {
    const html = renderDocumentHtml(
      { variant: "NONPELATIHAN", orientation: "landscape", sections: [{ key: "x", identity: [], columns: PESERTA_COLUMNS, rows: [] }] },
      { kopPng: PNG },
      { documentTitle: "x" },
    );
    expect(html).toContain('colspan="6">Belum ada data<');
    expect(html).toContain("size: A4 landscape");
  });

  it("hanya PNG valid (magic bytes) yang boleh menjadi gambar", () => {
    expect(pngDataUri(PNG)).toMatch(/^data:image\/png;base64,/);
    expect(() => pngDataUri(new TextEncoder().encode("<svg onload=alert(1)>"))).toThrow();
  });
});
