---------------------------- MODULE publishing ----------------------------
(*
  Formal safety specification for Instagram publishing execution, approval
  snapshots, and controlled upload recovery.
  Mirrors scripts/publishing-ledger.mjs, scripts/publishing-execution.mjs,
  and scripts/publishing-recovery-store.mjs.
*)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Captions,       \* Finite set of caption values, e.g. {"c1", "c2"}
  ArtifactHashes, \* Finite set of artifact hashes, e.g. {"h1"}
  MaxAttempts     \* Bound on attempts for finite TLC model checking, e.g. 3

VARIABLES
  itemState,            \* "queued" | "approved" | "rejected" | "uploading" | "container_created" | "processing" | "published" | "failed" | "unknown"
  caption,              \* Current item caption
  artifactHash,         \* Current artifact hash
  approvedCaption,      \* Approved caption snapshot or "NONE"
  approvedArtifactHash, \* Approved artifact hash snapshot or "NONE"
  safeToRetry,          \* BOOLEAN
  attempts,             \* Sequence of attempt records [phase, errorCode, safeToRetry, containerId, mediaId]
  recoveries            \* Sequence of recovery records [oldAttemptIdx, replacementAttemptIdx]

vars == <<itemState, caption, artifactHash, approvedCaption, approvedArtifactHash,
          safeToRetry, attempts, recoveries>>

ItemStates == {
  "queued", "approved", "rejected", "uploading", "container_created",
  "processing", "published", "failed", "unknown"
}

AttemptPhases == {
  "claimed", "create_requested", "container_created", "upload_requested",
  "processing", "publish_requested", "published", "failed", "unknown"
}

PhaseToItemState(p) ==
  CASE p = "claimed"           -> "uploading"
    [] p = "create_requested"  -> "uploading"
    [] p = "container_created" -> "container_created"
    [] p = "upload_requested"  -> "container_created"
    [] p = "processing"        -> "processing"
    [] p = "publish_requested" -> "processing"
    [] p = "published"         -> "published"
    [] p = "failed"            -> "failed"
    [] p = "unknown"           -> "unknown"

HasUnusedRecovery(attemptIdx) ==
  \E i \in 1..Len(recoveries) :
    recoveries[i].oldAttemptIdx = attemptIdx /\ recoveries[i].replacementAttemptIdx = 0

LatestAttempt ==
  IF Len(attempts) = 0
  THEN [phase |-> "NONE", errorCode |-> "NONE", safeToRetry |-> FALSE, containerId |-> "NONE", mediaId |-> "NONE"]
  ELSE attempts[Len(attempts)]

Init ==
  /\ itemState = "queued"
  /\ caption \in Captions
  /\ artifactHash \in ArtifactHashes
  /\ approvedCaption = "NONE"
  /\ approvedArtifactHash = "NONE"
  /\ safeToRetry = FALSE
  /\ attempts = <<>>
  /\ recoveries = <<>>

UpdateCaption(newCaption) ==
  /\ itemState \in {"queued", "approved"}
  /\ newCaption \in Captions
  /\ newCaption # caption
  /\ caption' = newCaption
  /\ itemState' = "queued"
  /\ approvedCaption' = "NONE"
  /\ approvedArtifactHash' = "NONE"
  /\ UNCHANGED <<artifactHash, safeToRetry, attempts, recoveries>>

Approve ==
  /\ itemState = "queued"
  /\ itemState' = "approved"
  /\ approvedCaption' = caption
  /\ approvedArtifactHash' = artifactHash
  /\ UNCHANGED <<caption, artifactHash, safeToRetry, attempts, recoveries>>

Reject ==
  /\ itemState \in {"queued", "approved"}
  /\ itemState' = "rejected"
  /\ UNCHANGED <<caption, artifactHash, approvedCaption, approvedArtifactHash,
                 safeToRetry, attempts, recoveries>>

ClaimAndBeginAttempt ==
  /\ itemState = "approved"
  /\ approvedCaption = caption
  /\ approvedArtifactHash = artifactHash
  /\ Len(attempts) < MaxAttempts
  /\ \/ Len(attempts) = 0
     \/ (LatestAttempt.phase = "failed" /\ LatestAttempt.safeToRetry)
     \/ (LatestAttempt.phase = "failed" /\ HasUnusedRecovery(Len(attempts)))
  /\ itemState' = "uploading"
  /\ LET newIdx == Len(attempts) + 1
         newAttempt == [phase |-> "claimed", errorCode |-> "NONE",
                        safeToRetry |-> FALSE, containerId |-> "NONE", mediaId |-> "NONE"]
     IN /\ attempts' = Append(attempts, newAttempt)
        /\ recoveries' = [i \in 1..Len(recoveries) |->
             IF recoveries[i].oldAttemptIdx = Len(attempts) /\ recoveries[i].replacementAttemptIdx = 0
             THEN [recoveries[i] EXCEPT !.replacementAttemptIdx = newIdx]
             ELSE recoveries[i]]
  /\ UNCHANGED <<caption, artifactHash, approvedCaption, approvedArtifactHash, safeToRetry>>

Checkpoint(nextPhase, errCode, retryable) ==
  /\ Len(attempts) > 0
  /\ itemState = PhaseToItemState(LatestAttempt.phase)
  /\ \/ (LatestAttempt.phase = "claimed" /\ nextPhase \in {"create_requested", "failed"})
     \/ (LatestAttempt.phase = "create_requested" /\ nextPhase \in {"container_created", "failed", "unknown"})
     \/ (LatestAttempt.phase = "container_created" /\ nextPhase \in {"upload_requested", "failed"})
     \/ (LatestAttempt.phase = "upload_requested" /\ nextPhase \in {"processing", "failed", "unknown"})
     \/ (LatestAttempt.phase = "processing" /\ nextPhase \in {"publish_requested", "failed", "unknown"})
     \/ (LatestAttempt.phase = "publish_requested" /\ nextPhase \in {"published", "unknown"})
  /\ (retryable => (nextPhase = "failed" /\ LatestAttempt.phase # "publish_requested"))
  /\ LET updated == [LatestAttempt EXCEPT
                       !.phase = nextPhase,
                       !.errorCode = errCode,
                       !.safeToRetry = retryable,
                       !.containerId = IF nextPhase = "container_created" THEN "c1" ELSE @,
                       !.mediaId = IF nextPhase = "published" THEN "m1" ELSE @]
     IN attempts' = [attempts EXCEPT ![Len(attempts)] = updated]
  /\ itemState' = PhaseToItemState(nextPhase)
  /\ safeToRetry' = retryable
  /\ UNCHANGED <<caption, artifactHash, approvedCaption, approvedArtifactHash, recoveries>>

RetrySafeFailure ==
  /\ itemState = "failed"
  /\ safeToRetry = TRUE
  /\ itemState' = "queued"
  /\ safeToRetry' = FALSE
  /\ approvedCaption' = "NONE"
  /\ approvedArtifactHash' = "NONE"
  /\ UNCHANGED <<caption, artifactHash, attempts, recoveries>>

ApplyControlledRecovery ==
  /\ Len(attempts) > 0
  /\ LatestAttempt.containerId # "NONE"
  /\ LatestAttempt.mediaId = "NONE"
  /\ approvedCaption = caption
  /\ approvedArtifactHash = artifactHash
  /\ \/ (itemState = "container_created" /\ LatestAttempt.phase = "upload_requested")
     \/ (itemState = "failed" /\ LatestAttempt.phase = "failed" /\ LatestAttempt.errorCode = "UPLOAD_PHASE_ERROR")
  /\ ~HasUnusedRecovery(Len(attempts))
  /\ attempts' = [attempts EXCEPT ![Len(attempts)] =
       [LatestAttempt EXCEPT !.phase = "failed", !.errorCode = "UPLOAD_PHASE_ERROR", !.safeToRetry = FALSE]]
  /\ recoveries' = Append(recoveries, [oldAttemptIdx |-> Len(attempts), replacementAttemptIdx |-> 0])
  /\ itemState' = "queued"
  /\ safeToRetry' = FALSE
  /\ approvedCaption' = "NONE"
  /\ approvedArtifactHash' = "NONE"
  /\ UNCHANGED <<caption, artifactHash>>

Terminated ==
  /\ \/ itemState \in {"published", "rejected", "unknown"}
     \/ (itemState = "failed" /\ ~safeToRetry)
     \/ Len(attempts) = MaxAttempts
  /\ UNCHANGED vars

Next ==
  \/ \E c \in Captions : UpdateCaption(c)
  \/ Approve
  \/ Reject
  \/ ClaimAndBeginAttempt
  \/ Checkpoint("create_requested", "NONE", FALSE)
  \/ Checkpoint("container_created", "NONE", FALSE)
  \/ Checkpoint("upload_requested", "NONE", FALSE)
  \/ Checkpoint("processing", "NONE", FALSE)
  \/ Checkpoint("publish_requested", "NONE", FALSE)
  \/ Checkpoint("published", "NONE", FALSE)
  \/ Checkpoint("failed", "UPLOAD_PHASE_ERROR", FALSE)
  \/ Checkpoint("failed", "CREATE_REJECTED", TRUE)
  \/ Checkpoint("unknown", "OUTCOME_UNCERTAIN", FALSE)
  \/ RetrySafeFailure
  \/ ApplyControlledRecovery
  \/ Terminated

Spec == Init /\ [][Next]_vars

(* Safety Invariants *)
TypeOK ==
  /\ itemState \in ItemStates
  /\ safeToRetry \in BOOLEAN

NoDoublePublish ==
  Cardinality({i \in 1..Len(attempts) : attempts[i].phase = "published"}) <= 1

NoAttemptAfterPublishRequested ==
  \A i \in 1..Len(attempts) :
    (attempts[i].phase = "publish_requested" \/ attempts[i].phase = "published") => i = Len(attempts)

ApprovalMatchesExecution ==
  (itemState \in {"uploading", "container_created", "processing", "published"}) =>
    (approvedCaption = caption /\ approvedArtifactHash = artifactHash)

ItemAttemptAgreement ==
  (itemState \in {"uploading", "container_created", "processing", "published", "unknown"}) =>
    (Len(attempts) > 0 /\ itemState = PhaseToItemState(LatestAttempt.phase))

RecoveryConsumedOnce ==
  \A i, j \in 1..Len(recoveries) :
    (i # j /\ recoveries[i].replacementAttemptIdx # 0) =>
      recoveries[i].replacementAttemptIdx # recoveries[j].replacementAttemptIdx

=============================================================================
