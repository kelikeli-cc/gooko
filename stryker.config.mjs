// Stryker mutation testing baseline config for Gooko's 5 highest-risk pure/stateful modules.
// Runs targeted node:test suites with PBT_FAILURE_DIR=none; intended for nightly/on-demand baseline measurement.
export default {
  packageManager: "pnpm",
  testRunner: "command",
  commandRunner: {
    command:
      process.env.STRYKER_TEST_CMD ||
      "PBT_FAILURE_DIR=none node --test test/push.test.ts test/time-sensitive.test.ts test/pbt-push-crypto.test.ts test/queue.test.ts test/access.test.ts test/files-core.test.ts test/files-markdown-rewrite.test.ts test/media-refs.test.ts test/pbt-media-refs.test.ts",
  },
  mutate: [
    "src/push/routing.ts",
    "src/push/time-sensitive.ts",
    "src/push/crypto.ts",
    "src/conversation-queue.ts",
    "src/access.ts",
    "src/shared/local-target.ts",
    "src/files/markdown-rewrite.ts",
  ],
  // .agents and .claude: Stryker cannot copy a link to a folder into its sandbox, and the skills there are such links.
  ignorePatterns: [".agents/**", ".claude/**", "apps/ios/**", "apps/desktop/out/**", "apps/desktop/dist/**", "docs/**", ".tear-failures/**", "reports/**"],
  reporters: ["clear-text", "json"],
  jsonReporter: {
    fileName: "reports/mutation/mutation.json",
  },
  concurrency: 4,
  timeoutMS: 10_000,
  timeoutFactor: 2.5,
  disableTypeChecks: true,
  // TypeScript 7 (tsgo) does not export the legacy JS `ts.parseConfigFileTextToJson` API used by TSConfigPreprocessor.
  // Because Node 24 executes `.ts` directly and type checking is disabled here, skip tsconfig rewriting cleanly.
  tsconfigFile: "stryker-no-tsconfig.json",
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
};
