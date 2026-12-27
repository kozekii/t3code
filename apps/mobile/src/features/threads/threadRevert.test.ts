import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  buildThreadFeed,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveMobileRevertTurnCountByUserMessageId,
  resolveMobileRevertFileRestore,
} from "./threadRevert";

function userMessageEntry(input: {
  id: string;
  runId: string;
  ordinal: number;
  inputIntent?: "turn_start" | "queued_turn" | "steer" | undefined;
  visibility?: "local" | "inherited";
}): ThreadFeedEntry {
  const timestamp = DateTime.makeUnsafe("2026-12-26T00:00:00.000Z");
  const threadId = ThreadId.make("thread");
  const id = TurnItemId.make("item-" + input.id);
  const [entry] = buildThreadFeed([
    {
      position: input.ordinal,
      visibility: input.visibility ?? "local",
      sourceThreadId: threadId,
      sourceItemId: id,
      item: {
        id,
        threadId,
        runId: RunId.make(input.runId),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: input.ordinal,
        status: "completed",
        title: null,
        startedAt: timestamp,
        completedAt: timestamp,
        updatedAt: timestamp,
        type: "user_message",
        messageId: MessageId.make(input.id),
        createdBy: "user",
        creationSource: "mobile",
        inputIntent: input.inputIntent ?? "turn_start",
        text: "hello",
        attachments: [],
      },
    },
  ]);
  if (entry?.type !== "message") throw new Error("Expected a mobile message");
  if (input.inputIntent === undefined) {
    const { inputIntent: _intent, ...message } = entry.message;
    return { ...entry, message };
  }
  return entry;
}

function checkpointSummary(runId: string, turnCount: number): ThreadCheckpointSummary {
  return {
    runId: RunId.make(runId),
    checkpointTurnCount: turnCount,
    checkpointRef: CheckpointRef.make(`ref-${turnCount}`),
    status: "ready",
    files: [],
    assistantMessageId: null,
    completedAt: "2026-12-26T00:00:00.000Z",
  };
}

describe("deriveMobileRevertTurnCountByUserMessageId", () => {
  it("maps turn_start and queued_turn user messages to their preceding checkpoint turn count", () => {
    const map = deriveMobileRevertTurnCountByUserMessageId({
      feed: [
        userMessageEntry({ id: "m1", runId: "r1", ordinal: 1 }),
        userMessageEntry({ id: "m2", runId: "r2", ordinal: 3, inputIntent: "queued_turn" }),
      ],
      checkpoints: [checkpointSummary("r1", 1), checkpointSummary("r2", 2)],
      threadStartCheckpointAvailable: true,
      unsettledRunId: null,
    });

    expect(map.get(MessageId.make("m1"))).toBe(0);
    expect(map.get(MessageId.make("m2"))).toBe(1);
  });

  it("omits unsettled runs, steer messages, and first turn when thread start checkpoint is unavailable", () => {
    const map = deriveMobileRevertTurnCountByUserMessageId({
      feed: [
        userMessageEntry({ id: "m1", runId: "r1", ordinal: 1 }),
        userMessageEntry({ id: "m2", runId: "r1", ordinal: 2, inputIntent: "steer" }),
        userMessageEntry({ id: "m3", runId: "r2", ordinal: 3 }),
      ],
      checkpoints: [checkpointSummary("r1", 1)],
      threadStartCheckpointAvailable: false,
      unsettledRunId: RunId.make("r2"),
    });

    expect(map.size).toBe(0);
  });

  it("resets predecessor tracking across history gaps", () => {
    const map = deriveMobileRevertTurnCountByUserMessageId({
      feed: [
        userMessageEntry({ id: "m1", runId: "r1", ordinal: 1 }),
        userMessageEntry({ id: "m2", runId: "r2", ordinal: 10 }),
        userMessageEntry({ id: "m3", runId: "r3", ordinal: 12 }),
      ],
      checkpoints: [checkpointSummary("r1", 1), checkpointSummary("r2", 2)],
      historyGaps: [{ ordinal: 5 }],
      threadStartCheckpointAvailable: true,
      unsettledRunId: null,
    });

    expect(map.get(MessageId.make("m1"))).toBe(0);
    expect(map.has(MessageId.make("m2"))).toBe(false);
    expect(map.get(MessageId.make("m3"))).toBe(2);
  });
});

describe("resolveMobileRevertFileRestore", () => {
  it("returns files for a ready non-conversationOnly checkpoint", () => {
    const result = resolveMobileRevertFileRestore(
      {
        checkpointScopes: [],
        checkpoints: [
          {
            id: CheckpointId.make("cp-1"),
            scopeId: CheckpointScopeId.make("scope-main"),
            runId: RunId.make("r1"),
            appRunOrdinal: 1,
            ordinalWithinScope: 1,
            ref: CheckpointRef.make("ref-1"),
            status: "ready",
            conversationOnly: false,
            files: [],
            completedAt: "2026-12-26T00:00:00.000Z",
          },
        ],
      } as unknown as Parameters<typeof resolveMobileRevertFileRestore>[0],
      1,
    );

    expect(result).toBe("files");
  });

  it("returns null when checkpoint is conversationOnly", () => {
    const result = resolveMobileRevertFileRestore(
      {
        checkpointScopes: [],
        checkpoints: [
          {
            id: CheckpointId.make("cp-1"),
            scopeId: CheckpointScopeId.make("scope-main"),
            runId: RunId.make("r1"),
            appRunOrdinal: 1,
            ordinalWithinScope: 1,
            ref: CheckpointRef.make("ref-1"),
            status: "ready",
            conversationOnly: true,
            files: [],
            completedAt: "2026-12-26T00:00:00.000Z",
          },
        ],
      } as unknown as Parameters<typeof resolveMobileRevertFileRestore>[0],
      1,
    );

    expect(result).toBeNull();
  });
});
