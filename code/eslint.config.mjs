import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import localRules from "./eslint-rules/index.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    plugins: {
      local: localRules,
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
      }],
      // React Compiler optimality hints — not correctness issues
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",

      // Pattern-guard rules. Each catches a shape that broke in an audit
      // round — see comments in eslint-rules/index.mjs.
      "local/no-hand-rolled-currency": "error",
      "local/no-workers-hazards": "error",
      "local/pg-helpers-require-org": "error",
    },
  },
  // WEB-3 (t_4a763c60) house rule: register UI imports buttons/inputs ONLY via
  // the Bp* wrapper layer — the 64/72px touch floors and the D1 hover/pressed
  // tints live in src/components/register/bp-button.tsx / bp-touch-input.tsx,
  // so importing the Astryx primitives directly bypasses the register's
  // geometry + state contract. Enforced below; the bp-* wrappers themselves
  // are the sanctioned import point (exemption object right after).
  {
    files: ["src/app/register/**", "src/components/register/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@astryxdesign/core/(Button|TextInput)$",
              message:
                "Register buttons/inputs go through the Bp* wrappers (src/components/register/bp-button / bp-touch-input) — WEB-3 house rule, see docs/evidence/t_4a763c60.md.",
            },
            {
              regex: "^@astryxdesign/core$",
              importNames: ["Button", "TextInput"],
              message:
                "Register buttons/inputs go through the Bp* wrappers (src/components/register/bp-button / bp-touch-input) — WEB-3 house rule, see docs/evidence/t_4a763c60.md.",
            },
          ],
        },
      ],
    },
  },
  // The Bp* wrapper files ARE the import point for the primitives.
  {
    files: ["src/components/register/bp-*.tsx"],
    rules: {
      "no-restricted-imports": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    // Storybook build output (WEB-2, t_cfadb264) — minified bundles, not source
    "storybook-static/**",
    "next-env.d.ts",
    // Build artifacts from prior deploys / OpenNext
    ".next-old-*/**",
    ".open-next/**",
    ".open-next-old*/**",
    // Local rule source doesn't need to conform to its own rules
    "eslint-rules/**",
    // Dev / sim scripts — CommonJS-style smoke tests, not production code
    "scripts/smoke-test.js",
  ]),
]);

export default eslintConfig;
