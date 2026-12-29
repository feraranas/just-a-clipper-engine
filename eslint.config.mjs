import { config } from "@remotion/eslint-config-flat";

const node22Globals = {
  AbortController: "readonly",
  AbortSignal: "readonly",
  Blob: "readonly",
  Buffer: "readonly",
  DOMException: "readonly",
  Event: "readonly",
  EventTarget: "readonly",
  FormData: "readonly",
  Headers: "readonly",
  ReadableStream: "readonly",
  Request: "readonly",
  Response: "readonly",
  TextDecoder: "readonly",
  TextEncoder: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  WebSocket: "readonly",
  clearImmediate: "readonly",
  clearInterval: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  crypto: "readonly",
  fetch: "readonly",
  performance: "readonly",
  process: "readonly",
  queueMicrotask: "readonly",
  setImmediate: "readonly",
  setInterval: "readonly",
  setTimeout: "readonly",
  structuredClone: "readonly",
};

const browserGlobals = {
  EventSource: "readonly",
  HTMLElement: "readonly",
  document: "readonly",
  localStorage: "readonly",
  location: "readonly",
  navigator: "readonly",
  window: "readonly",
};

export default [
  {
    ignores: [
      "public/generated/**",
      "public/job-debug/app.js",
      "public/job-debug/app.css",
      "public/studio/app.js",
      "public/studio/app.css",
      ".local/**",
      ".agents/**",
      ".claude/**",
      ".cursor/**",
      "skills/**",
    ],
  },
  ...config,
  {
    files: ["scripts/**/*.mjs", "plugins/**/*.mjs", "public/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2025,
      sourceType: "module",
      globals: node22Globals,
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "no-empty": "error",
      "no-unreachable": "error",
      "no-constant-condition": "error",
      "no-dupe-keys": "error",
      "no-var": "error",
      eqeqeq: ["error", "smart"],
    },
  },
  {
    files: ["scripts/**/*.mjs", "plugins/**/*.mjs"],
    ignores: ["scripts/sqlite-open.mjs", "**/*.test.mjs"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='DatabaseSync']",
          message:
            "Use openSqlite() from scripts/sqlite-open.mjs instead of new DatabaseSync() directly.",
        },
      ],
    },
  },
  {
    files: ["plugins/audiogram-helper/*-runner.mjs"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:child_process",
              importNames: ["spawn"],
              message:
                "Use launchWorkerProcess() from ./worker-process.mjs instead of spawning directly in MCP runners.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/studio/**/*.{ts,tsx}"],
    rules: {
      "@remotion/warn-native-media-tag": "off",
    },
  },
  {
    files: ["public/**/*.mjs", "plugins/audiogram-helper/ui/**/*.mjs"],
    languageOptions: {
      globals: {
        ...node22Globals,
        ...browserGlobals,
      },
    },
  },
];
