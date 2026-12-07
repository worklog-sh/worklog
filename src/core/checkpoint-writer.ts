import type { StorageAdapter } from '../storage/adapter.js';
import type { Checkpoint } from '../storage/types.js';
import { redactText, type RedactionOptions } from './redaction.js';

export type CheckpointWriter = {
  append(checkpoint: Checkpoint): Promise<Checkpoint>;
};

export function createCheckpointWriter(
  storage: Pick<StorageAdapter, 'appendCheckpoint'>,
  redactionOptions: RedactionOptions = {},
): CheckpointWriter {
  return {
    append(checkpoint) {
      const redactedCheckpoint: Checkpoint = {
        ...checkpoint,
        summary: redactText(checkpoint.summary, redactionOptions),
        ...(checkpoint.nextStep === undefined
          ? {}
          : { nextStep: redactText(checkpoint.nextStep, redactionOptions) }),
      };

      return storage.appendCheckpoint(redactedCheckpoint);
    },
  };
}
