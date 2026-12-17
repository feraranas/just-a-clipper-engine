import test from "node:test";
import assert from "node:assert/strict";
import { assertLiveMutationAllowed } from "./live-mutation-guard.mjs";
import { resolveStorageConfig } from "./storage-config.mjs";
import { runPublishingCli } from "./publishing-run.mjs";
import { runRecoveryCli } from "./publishing-recover.mjs";

test("assertLiveMutationAllowed blocks offline verification mode unconditionally", () => {
  assert.throws(
    () =>
      assertLiveMutationAllowed({
        environment: { AUDIOGRAM_VERIFY_OFFLINE: "1" },
        targetDbPath: "/tmp/scratch/publishing.sqlite",
        operation: "publishing:run --live",
      }),
    /AUDIOGRAM_VERIFY_OFFLINE/,
  );
});

test("assertLiveMutationAllowed blocks default production ledger in CI but allows explicit temp DB", () => {
  const defaultDb = resolveStorageConfig({}).publishingDb;
  assert.throws(
    () =>
      assertLiveMutationAllowed({
        environment: { CI: "true" },
        targetDbPath: defaultDb,
        operation: "publishing:run --live",
      }),
    /default production ledger under CI/,
  );
  assert.doesNotThrow(() =>
    assertLiveMutationAllowed({
      environment: { CI: "true" },
      targetDbPath: "/tmp/ci-fixture/publishing.sqlite",
      operation: "publishing:run --live",
    }),
  );
});

test("publishing-run --live and publishing-recover --apply refuse execution when AUDIOGRAM_VERIFY_OFFLINE=1", async () => {
  const pubOutputs = [];
  const pubCode = await runPublishingCli(["--item", "item-1", "--live"], {
    environment: {
      AUDIOGRAM_VERIFY_OFFLINE: "1",
      INSTAGRAM_ACCESS_TOKEN: "tok",
      INSTAGRAM_ACCOUNT_ID: "123",
      INSTAGRAM_PAGE_ID: "456",
      INSTAGRAM_USERNAME: "demo",
    },
    output: (v) => pubOutputs.push(v),
    makeClient: () => {
      throw new Error("should not create Instagram client");
    },
  });
  assert.equal(pubCode, 1);
  assert.equal(pubOutputs[0].status, "stopped");

  const recOutputs = [];
  const recCode = await runRecoveryCli(
    [
      "--item",
      "item-1",
      "--apply",
      "--expected-attempt",
      "att-1",
      "--expected-container",
      "12345",
    ],
    {
      environment: {
        AUDIOGRAM_VERIFY_OFFLINE: "1",
        INSTAGRAM_ACCESS_TOKEN: "tok",
        INSTAGRAM_ACCOUNT_ID: "123",
        INSTAGRAM_PAGE_ID: "456",
        INSTAGRAM_USERNAME: "demo",
      },
      output: (v) => recOutputs.push(v),
      makeStore: () => {
        throw new Error("should not open recovery store");
      },
    },
  );
  assert.equal(recCode, 1);
  assert.equal(recOutputs[0].status, "stopped");
});
