import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Every image here is a canvas data URL or a frame behind the site password; the image optimiser would
    // only add a second, unauthenticated path to the same pixels.
    rules: { "@next/next/no-img-element": "off" },
  },
  {
    // The offline eval harness reads loosely shaped JSON from earlier runs; the app and src/review stay strict.
    files: ["scripts/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "legacy/**",
  ]),
]);

export default eslintConfig;
