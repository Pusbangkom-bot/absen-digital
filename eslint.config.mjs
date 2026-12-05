import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/**
 * Aturan batas modul (docs/05 §1) ditegakkan dengan `no-restricted-imports`
 * bawaan ESLint — tanpa plugin tambahan (OD-19e).
 */
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    ".next-*/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/generated/**",
    ".local/**",
    "var/**",
    "reference/**",
    "test-results/**",
    "playwright-report/**",
  ]),
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": ["error", { allow: ["warn", "error"] }],
      "react/no-danger": "error",
    },
  },
  // Domain murni: tidak boleh bergantung pada infrastruktur, framework, atau DB.
  {
    files: ["src/modules/*/domain/**/*.ts", "src/shared/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/generated/*", "@prisma/*", "pg", "playwright", "next", "next/*", "react", "react-dom", "@/shared/db", "@/shared/db/*", "@/shared/security/*", "@/shared/config/*", "node:fs", "node:fs/*"], message: "Lapisan domain harus murni (docs/05 §1)." },
            { group: ["**/infrastructure/**", "**/interface/**", "**/application/**"], message: "Domain tidak boleh bergantung pada lapisan lain." },
          ],
        },
      ],
    },
  },
  // UI (app/ & komponen) tidak boleh mengakses database atau infrastruktur modul secara langsung.
  {
    files: ["src/app/**/*.{ts,tsx}", "src/shared/ui/**/*.{ts,tsx}", "src/modules/*/interface/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/generated/*", "@prisma/*", "pg", "@/shared/db", "@/shared/db/*"], message: "UI tidak boleh mengakses database langsung; gunakan application service modul." },
            { group: ["@/modules/*/infrastructure", "@/modules/*/infrastructure/*"], message: "Gunakan API publik modul (index.ts / application)." },
          ],
        },
      ],
    },
  },
  // Modul lain hanya boleh diakses lewat barrel publik (index.ts).
  {
    files: ["src/modules/**/*.{ts,tsx}"],
    ignores: ["src/modules/*/domain/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/generated/*"], message: "Gunakan @/shared/db untuk akses Prisma client." },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
