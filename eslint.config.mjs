import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".netlify/**",
    "out/**",
    "build/**",
    "coverage/**",
    "scratch/**",
    // Made by tools/prepare-voice-dsp.mjs from two packages, unchanged.
    "public/worklets/voice/vendor/**",
    "training_data/awesome_strudel_raw/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
