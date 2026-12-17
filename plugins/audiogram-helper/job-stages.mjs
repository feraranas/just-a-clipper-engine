// Keep tool responses, CLI result validation, event projection, and debug views in agreement.
export const JOB_STAGES = Object.freeze([
  "worker",
  "intake",
  "metadata",
  "setup",
  "transcript",
  "selection",
  "jev",
  "assets",
  "render",
  "artifact_verification",
]);

export const JOB_STATUSES = Object.freeze([
  "queued",
  "running",
  "complete",
  "partial",
  "failed",
  "no_clips",
]);

export const JOB_FAILURE_CODES = Object.freeze([
  "WORKER_FAILED",
  "WORKER_PROCESS_FAILED",
  "CLI_CONTRACT_INVALID",
  "WORKER_EXITED",
  "INTAKE_FAILED",
  "INVALID_URL",
  "METADATA_FAILED",
  "PIPELINE_SETUP_FAILED",
  "TRANSCRIPT_FAILED",
  "SELECTION_FAILED",
  "SELECTION_INVALID_CUE",
  "SELECTION_INVALID_OUTPUT",
  "JEV_FAILED",
  "ASSET_FAILED",
  "RENDER_FAILED",
  "ARTIFACT_VERIFICATION_FAILED",
  "NO_VERIFIED_ARTIFACTS",
  "PROCESSING_FAILED",
]);
