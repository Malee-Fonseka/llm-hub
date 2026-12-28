// @ts-check
import js from "@eslint/js";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "**/coverage/",
      "**/.wrangler/",
      "**/worker-configuration.d.ts",
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // Root config files are not part of any package tsconfig.
          allowDefaultProject: ["*.js", "scripts/*.mjs"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  comments.recommended,
  {
    rules: {
      // CLAUDE.md: no `any`, no unexplained non-null assertions. An exception needs
      // `// eslint-disable-next-line <rule> -- <reason>`.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/disable-enable-pair": ["error", { allowWholeFile: true }],
    },
  },
  {
    // Every log line goes through the logger, where the tests check it (SECURITY §14).
    files: ["apps/*/src/**", "apps/connector/page/**", "packages/*/src/**"],
    ignores: ["apps/worker/src/log.ts"],
    rules: { "no-console": "error" },
  },
  {
    // Shared by both platforms (ADR-017); `tsconfig.shared.json` finds the rest.
    files: ["apps/worker/src/**"],
    ignores: ["apps/worker/src/hub/NodeHub.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^cloudflare:",
              message:
                "Only the Durable Object may know Cloudflare. Pass what you need in (hub/platform.ts).",
            },
          ],
        },
      ],
    },
  },
  {
    // React: rules of hooks and exhaustive effect dependencies (task 0.4).
    files: ["apps/web/**/*.{ts,tsx}"],
    ...reactHooks.configs.flat["recommended-latest"],
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Node helper scripts (root and per package).
    files: ["scripts/*.mjs", "apps/*/scripts/*.mjs", "packages/*/scripts/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
  },
);
