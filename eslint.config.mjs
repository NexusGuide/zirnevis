// ESLint (CI): only rules that catch real bugs, as errors. The scripts inside index.html are checked for syntax by
// scripts/check-inline.mjs; style is left alone on purpose.
const bugRules = {
  "no-dupe-keys": "error", "no-dupe-args": "error", "no-dupe-else-if": "error", "no-duplicate-case": "error",
  "no-unreachable": "error", "no-unsafe-finally": "error", "no-unsafe-negation": "error", "no-self-assign": "error",
  "no-func-assign": "error", "no-const-assign": "error", "no-import-assign": "error", "valid-typeof": "error",
  "use-isnan": "error", "no-loss-of-precision": "error", "no-compare-neg-zero": "error", "no-sparse-arrays": "error",
  "no-invalid-regexp": "error", "no-unsafe-optional-chaining": "error", "getter-return": "error", "no-setter-return": "error",
  "for-direction": "error", "no-constant-binary-expression": "error", "no-async-promise-executor": "error"
};
export default [
  { ignores: ["node_modules/**", "**/node_modules/**", "www/**", "android/**", "**/*.min.js"] },
  { files: ["**/*.js"], languageOptions: { ecmaVersion: 2023, sourceType: "script" }, rules: bugRules },
  { files: ["proxy/**/*.js", "**/*.mjs"], languageOptions: { ecmaVersion: 2023, sourceType: "module" }, rules: bugRules },
  { files: ["of-worker.js"], languageOptions: { sourceType: "module" } }
];
