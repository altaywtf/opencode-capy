import uinaf, { env, ignorePatterns, options } from "@uinaf/oxlint-config/vite-plus"
import { defineConfig } from "vite-plus"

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
  fmt: { semi: false, printWidth: 120, ignorePatterns: ["pnpm-lock.yaml"] },
  lint: {
    extends: [uinaf],
    env,
    ignorePatterns,
    options: { ...options, denyWarnings: true, typeCheck: true },
    rules: {
      ...Object.fromEntries(NOT_ADOPTED.map((rule) => [rule, "off"])),
      "no-console": "off",
    },
  },
  staged: { "*": "vp check --fix" },
  test: { dir: "test", include: ["*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 },
})
