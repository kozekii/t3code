import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { findRevertCheckpoint } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import * as Haptics from "expo-haptics";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import type { AlertButton } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  flushComposerDrafts,
  setComposerDraftContext,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { resolveMobileRevertFileRestore } from "./threadRevert";

export interface RevertToMessageRequest {
  readonly turnCount: number;
  readonly messageId: MessageId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext;
}

export function useRevertToMessage(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly detailRef: ScopedThreadRef | null;
  readonly composerDraftKey: string | null;
  readonly isWorking: boolean;
  readonly onRestored?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const revertCheckpoint = useAtomCommand(threadEnvironment.revertCheckpoint, "revert checkpoint");
  const [isReverting, setIsReverting] = useState(false);

  const executeRevert = async (request: RevertToMessageRequest, restoreFiles: boolean) => {
    if (isReverting) return;
    setIsReverting(true);
    void Haptics.selectionAsync();
    try {
      const projection =
        input.detailRef === null
          ? null
          : (appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(input.detailRef))
              ?.projection ?? null);
      const checkpoint =
        projection &&
        Array.isArray(projection.checkpoints) &&
        Array.isArray(projection.checkpointScopes)
          ? findRevertCheckpoint(projection, request.turnCount)
          : undefined;
      const commandId = CommandId.make(uuidv4());
      const result = await revertCheckpoint({
        environmentId: input.environmentId,
        input: {
          commandId,
          threadId: input.threadId,
          turnCount: request.turnCount,
          restoreFiles,
          ...(checkpoint === undefined
            ? {}
            : { checkpointId: checkpoint.id, scopeId: checkpoint.scopeId }),
        },
      });
      if (isAtomCommandInterrupted(result)) return;
      if (result._tag !== "Success") {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not rewind chat`,
          thrownErrorMessage(error, messages) ?? gt`Please try again.`,
        );
        return;
      }
      if (input.composerDraftKey !== null) {
        setComposerDraftText(input.composerDraftKey, request.text);
        if (request.context !== undefined) {
          setComposerDraftContext(input.composerDraftKey, request.context);
        }
        await flushComposerDrafts();
      }
      input.onRestored?.();
    } finally {
      setIsReverting(false);
    }
  };

  const requestRevert = (request: RevertToMessageRequest) => {
    if (isReverting) return;
    if (input.isWorking) {
      Dialog.alert(
        gt`Turn in progress`,
        gt`Interrupt the current turn before reverting checkpoints.`,
      );
      return;
    }
    const projection =
      input.detailRef === null
        ? null
        : (appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(input.detailRef))
            ?.projection ?? null);
    const fileRestore = resolveMobileRevertFileRestore(projection, request.turnCount);

    const description =
      fileRestore === "repositories"
        ? messages(
            msg(
              "Rewind chat to before this message. Your prompt returns to the composer. “Revert repositories too” also undoes your own edits in this thread’s repository worktrees. Files in the project folder itself stay as they are.",
            ),
          )
        : messages(
            msg(
              "Rewind chat to before this message. Your prompt returns to the composer. “Revert files too” also undoes your own edits.",
            ),
          );

    const buttons: AlertButton[] = [{ text: messages(msg("Cancel")), style: "cancel" }];
    if (fileRestore !== null) {
      buttons.push({
        text:
          fileRestore === "repositories"
            ? messages(msg("Revert repositories too"))
            : messages(msg("Revert files too")),
        style: "destructive",
        onPress: () => {
          void executeRevert(request, true);
        },
      });
    }
    buttons.push({
      text: messages(msg("Revert and keep changes")),
      style: "default",
      onPress: () => {
        void executeRevert(request, false);
      },
    });

    Dialog.alert(messages(msg("Edit from here?")), description, buttons);
  };

  return {
    isReverting,
    requestRevert,
  };
}
