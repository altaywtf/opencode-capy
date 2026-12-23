import uinaf, { env, ignorePatterns, options } from "@uinaf/oxlint-config"
import { defineConfig } from "oxlint"

const NOT_ADOPTED = [
  "anti-slop/no-runtime-typeof",
  "anti-slop/no-unknown-parameters",
  "anti-slop/require-readable-spacing",
  "anti-slop/require-safety-comment-for-type-assertion",
  "curly",
  "no-empty",
  "no-promise-executor-return",
  "oxc/no-accumulating-spread",
  "quality/no-array-filter-map",
  "quality/no-chained-type-assertions",
  "quality/no-conditional-empty-object-spread",
  "quality/no-unsafe-dictionary-type",
  "typescript/no-misused-promises",
  "typescript/no-misused-spread",
  "typescript/no-non-null-assertion",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-call",
  "typescript/no-unsafe-member-access",
  "typescript/no-unsafe-return",
  "typescript/no-unsafe-type-assertion",
]

export default defineConfig({
  extends: [uinaf],
  env,
  ignorePatterns,
  options,
  rules: {
    ...Object.fromEntries(NOT_ADOPTED.map((rule) => [rule, "off"])),
    "no-console": "off",
    "typescript/no-floating-promises": [
      "error",
      { allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["describe", "it"] }] },
    ],
  },
})
