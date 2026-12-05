import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { BASE, loginUi, resetRateLimits } from "./helpers";

test("PoC PDF: unduh langsung dari server (bukan dialog cetak), A4, berkas PDF valid", async ({ page }) => {
  await resetRateLimits();
  await loginUi(page);
  await expect(page).toHaveURL(`${BASE}/`);
  await expect(page.getByText("Uji PDF — mode pengembangan")).toBeVisible();
  let printCalled = false;
  await page.exposeFunction("__printCalled", () => {
    printCalled = true;
  });
  await page.evaluate(() => {
    window.print = () => (window as unknown as { __printCalled: () => void }).__printCalled();
  });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "A4 Portrait" }).nth(1).click(); // Pengajar Pelatihan
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("UJI_Daftar-Hadir_Pengajar_A4-Portrait_data-sintetis.pdf");
  const file = await download.path();
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(bytes.toString("latin1")).toMatch(/\/MediaBox \[0 0 594\.9\d+ 841\.9\d+\]/);
  expect(printCalled).toBe(false);
  expect(page.context().pages()).toHaveLength(1); // tidak membuka tab baru
});

test("PoC PDF: header respons attachment + no-store; tanpa sesi → 401", async ({ request, playwright }) => {
  const anon = await playwright.request.newContext({ baseURL: BASE });
  expect((await anon.get("/api/admin/pdf-poc?variant=peserta")).status()).toBe(401);
  await anon.dispose();
  await request.post("/api/auth/login", {
    data: { username: process.env.E2E_ADMIN_USERNAME, password: process.env.E2E_ADMIN_PASSWORD },
    headers: { Origin: BASE },
  });
  const r = await request.get("/api/admin/pdf-poc?variant=nonpelatihan&orientation=landscape");
  expect(r.status()).toBe(200);
  expect(r.headers()["content-type"]).toBe("application/pdf");
  expect(r.headers()["content-disposition"]).toMatch(/^attachment; filename="UJI_Daftar-Hadir_Nonpelatihan_A4-Landscape_data-sintetis\.pdf"/);
  expect(r.headers()["cache-control"]).toBe("no-store");
  expect((await r.body()).toString("latin1")).toMatch(/\/MediaBox \[0 0 841\.9\d+ 594\.9\d+\]/);
  expect((await request.get("/api/admin/pdf-poc?variant=tidak-valid")).status()).toBe(400);
});
