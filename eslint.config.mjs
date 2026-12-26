import js from "@eslint/js";

// Prettier keeps the formatting; these rules look for mistakes
const readonly = (names) => Object.fromEntries(names.map((name) => [name, "readonly"]));

const EVERYWHERE = ["TextDecoder", "TextEncoder", "console"];
const GJS = ["ARGV", "global", "imports", "log", "logError", "print", "printerr"];
const NODE = ["__dirname", "module", "process", "require", "setImmediate", "setTimeout"];

export default [
  { ignores: ["dist/", "temp/", "node_modules/", "lib/prefs/metadata.js"] },
  js.configs.recommended,
  {
    rules: {
      // (what a caught error says does not always matter)
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: { globals: readonly([...EVERYWHERE, ...GJS]) },
  },
  {
    files: ["tests/*.js"],
    languageOptions: { sourceType: "commonjs", globals: readonly(NODE) },
  },
];
