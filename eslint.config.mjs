import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import ts from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    ".next/**", "next-env.d.ts", ".scratch/**", ".claude/**", ".vercel/**",
    "build/**", "out/**", "coverage/**", "e2e/.results/**", "playwright-report/**", "test-results/**",
  ]),
  js.configs.recommended,
  { languageOptions: { globals: globals.node } },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [ts.configs.recommended],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  // The inbound sanitizer explicitly removes control characters, including NUL.
  { files: ["lib/inbound/text.ts"], rules: { "no-control-regex": "off" } },
  // Simulate a provider that fails before the first streamed chunk.
  { files: ["lib/chat/handler.test.ts"], rules: { "require-yield": "off" } },
]);
