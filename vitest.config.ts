import path from "node:path";
import { config as loadEnv } from "dotenv";
import { defineConfig } from "vitest/config";

loadEnv({ quiet: true });

const alias = { "@": path.resolve(__dirname, "src") };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
        },
      },
      {
        // Route handler dipanggil langsung oleh uji integrasi: "server-only" diganti stub (Node, bukan bundel klien).
        resolve: { alias: { ...alias, "server-only": path.resolve(__dirname, "tests/support/server-only-stub.ts") } },
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.int.test.ts"],
          globalSetup: ["tests/integration/global-setup.ts"],
          // Integrasi memakai satu database uji: jalankan berurutan.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
          env: {
            NODE_ENV: "test",
            DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
            APP_BASE_URL: "http://localhost:3100",
          },
        },
      },
    ],
  },
});
