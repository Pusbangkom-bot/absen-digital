import type { SignatureBank } from "./fixtures";

/**
 * Tanda tangan UJI nonpersonal: coretan kurva acak deterministik + label "UJI",
 * dirender menjadi PNG transparan. Bukan tanda tangan siapa pun dan bukan berasal dari nama.
 */
function scribblePath(seed: number, w: number, h: number): string {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  let d = `M ${(0.06 * w).toFixed(1)} ${(0.6 * h).toFixed(1)}`;
  const steps = 7;
  for (let i = 1; i <= steps; i++) {
    const x = (0.06 + (0.86 * i) / steps) * w;
    const y = (0.25 + rnd() * 0.55) * h;
    const cx = x - (0.5 * 0.86 * w) / steps;
    const cy = (rnd() < 0.5 ? 0.05 : 0.95) * h;
    d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d;
}

function svg(seed: number, w: number, h: number): string {
  const fs = Math.max(10, Math.round(Math.min(w, h) * 0.18));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<path d="${scribblePath(seed, w, h)}" fill="none" stroke="#1a237e" stroke-width="${Math.max(2, Math.round(h / 40))}" stroke-linecap="round" stroke-linejoin="round"/>
<text x="${w - 4}" y="${h - 4}" text-anchor="end" font-family="Arial" font-size="${fs}" font-weight="bold" fill="#1a237e" opacity="0.85">UJI</text>
</svg>`;
}

export async function generateSignatureBank(): Promise<SignatureBank> {
  const { chromium } = await import("playwright"); // M9.3B.2: dimuat malas (lihat chromium-renderer.ts)
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    const shot = async (seed: number, w: number, h: number) => {
      await page.setViewportSize({ width: w, height: h });
      await page.setContent(`<html><body style="margin:0;background:transparent">${svg(seed, w, h)}</body></html>`);
      return new Uint8Array(await page.screenshot({ omitBackground: true, type: "png", clip: { x: 0, y: 0, width: w, height: h } }));
    };
    const normal: Uint8Array[] = [];
    for (let i = 0; i < 6; i++) normal.push(await shot(1000 + i * 37, 400, 160));
    const wide = await shot(4242, 900, 90);
    const tall = await shot(777, 160, 420);
    return { normal, wide, tall };
  } finally {
    await browser.close();
  }
}
