import {
  findRevertCheckpoint,
  type ThreadCheckpointSummary,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import { repositoryCheckpointScopeIds } from "@t3tools/client-runtime/state/thread-repositories";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";

export type MobileRevertFileRestoreKind = "files" | "repositories" | null;

function isRewindableCheckpoint(checkpoint: Pick<OrchestrationV2Checkpoint, "status">): boolean {
  return checkpoint.status !== "stale";
}

/**
 * Maps each rewindable user message id in a mobile thread feed to the checkpoint turn count
 * immediately preceding its run. Mirrors `deriveRevertTurnCountByUserMessageId` in `apps/web`.
 */
export function deriveMobileRevertTurnCountByUserMessageId(input: {
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly checkpoints: ReadonlyArray<ThreadCheckpointSummary>;
  readonly historyGaps?: ReadonlyArray<{ readonly ordinal: number }> | undefined;
  readonly threadStartCheckpointAvailable: boolean;
  readonly unsettledRunId?: RunId | null;
}): Map<MessageId, number> {
  const turnCountByRunId = new Map(
    input.checkpoints
      .filter(isRewindableCheckpoint)
      .map((checkpoint) => [checkpoint.runId, checkpoint.checkpointTurnCount]),
  );
  const targetByRunId = new Map<RunId, number | undefined>();
  const byUserMessageId = new Map<MessageId, number>();
  const historyGaps = input.historyGaps ?? [];
  let nextGap = 0;
  let previousRunId: RunId | null = null;

  for (const entry of input.feed) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.projectedItem?.visibility === "inherited") continue;
    const ordinal = message.projectedItem?.item.ordinal;
    if (
      ordinal !== undefined &&
      nextGap < historyGaps.length &&
      ordinal >= historyGaps[nextGap]!.ordinal
    ) {
      while (nextGap < historyGaps.length && ordinal >= historyGaps[nextGap]!.ordinal) {
        nextGap += 1;
      }
      previousRunId = null;
      targetByRunId.clear();
    }
    const runId = message.runId;
    if (runId == null) continue;
    if (!targetByRunId.has(runId)) {
      targetByRunId.set(
        runId,
        previousRunId === null
          ? nextGap === 0 && input.threadStartCheckpointAvailable
            ? 0
            : undefined
          : turnCountByRunId.get(previousRunId),
      );
      previousRunId = runId;
    }
    if (message.role !== "user" || message.runId === input.unsettledRunId) continue;
    if (
      message.inputIntent !== undefined &&
      message.inputIntent !== "turn_start" &&
      message.inputIntent !== "queued_turn"
    ) {
      continue;
    }
    const target = targetByRunId.get(runId);
    if (target !== undefined) byUserMessageId.set(message.id, target);
  }

  return byUserMessageId;
}

/**
 * Determines whether reverting to `turnCount` can restore workspace files, tracked repositories,
 * or only conversation history (`null`).
 */
export function resolveMobileRevertFileRestore(
  projection:
    | Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes">
    | null
    | undefined,
  turnCount: number,
): MobileRevertFileRestoreKind {
  if (
    !projection ||
    !Array.isArray(projection.checkpoints) ||
    !Array.isArray(projection.checkpointScopes)
  ) {
    return null;
  }
  const checkpoint = findRevertCheckpoint(projection, turnCount);
  if (checkpoint && checkpoint.status === "ready" && checkpoint.conversationOnly !== true) {
    return "files";
  }
  const repositoryScopes = repositoryCheckpointScopeIds(projection.checkpointScopes);
  if (repositoryScopes.size > 0) {
    const hasReadyRepoCheckpoint = projection.checkpoints.some(
      (entry) =>
        repositoryScopes.has(entry.scopeId) &&
        entry.status === "ready" &&
        (entry.appRunOrdinal === turnCount ||
          (entry.appRunOrdinal === null && entry.ordinalWithinScope === turnCount)),
    );
    if (hasReadyRepoCheckpoint) return "repositories";
  }
  return null;
}
