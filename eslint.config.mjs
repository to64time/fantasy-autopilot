/**
 * The code checks (audit H-25; Kyle, Dec 21 2026, "do all 4": "add automatic code checks"). Only correctness rules,
 * with TypeScript's types: a promise nobody awaits (a Trigger.dev task can end before the write it started), a promise
 * passed where nothing waits for it, and an import or local that is never used. No style or formatting rules, so the
 * check never asks for a reformat. `pnpm lint`; `pnpm check` runs it after the typecheck.
 */
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  // Plain JS (the hooks, the service worker) has no types for these rules; mlb/ is Python.
  { ignores: ["**/node_modules/**", "**/.next/**", "**/.trigger/**", "mlb/**", "data/**", "**/*.d.ts", "**/*.js", "**/*.mjs", "**/*.cjs"] },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tseslint.parser,
      // Each file is checked with its own tsconfig (the root one, or apps/web's); the vitest setup file is in neither.
      parserOptions: { projectService: { allowDefaultProject: ["vitest.global-setup.ts"] }, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      // Unused imports and locals; a function's unused parameters and a catch's error are left alone.
      "@typescript-eslint/no-unused-vars": ["error", { vars: "all", args: "none", caughtErrors: "none", ignoreRestSiblings: true }],
    },
  },
);
