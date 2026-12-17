import { resolve } from "node:path";
import { resolveStorageConfig } from "./storage-config.mjs";

export function assertLiveMutationAllowed({
  environment = process.env,
  targetDbPath,
  operation,
}) {
  if (
    environment.AUDIOGRAM_VERIFY_OFFLINE === "1" ||
    environment.AUDIOGRAM_VERIFY_OFFLINE === "true"
  ) {
    throw new Error(
      `Refusing ${operation}: AUDIOGRAM_VERIFY_OFFLINE is enabled.`,
    );
  }
  const inCi = environment.CI === "true" || environment.CI === "1";
  if (inCi) {
    const defaultDb = resolve(resolveStorageConfig({}).publishingDb);
    if (!targetDbPath || resolve(targetDbPath) === defaultDb) {
      throw new Error(
        `Refusing ${operation} against default production ledger under CI.`,
      );
    }
  }
}
