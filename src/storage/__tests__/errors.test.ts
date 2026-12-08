import { describe, expect, it } from 'vitest';
import {
  ConflictError,
  ConnectionError,
  InvalidTransitionError,
  NotFoundError,
  StorageError,
  ValidationError,
} from '../errors.js';

describe('storage errors', () => {
  it.each([
    [NotFoundError, 'NOT_FOUND'],
    [ConflictError, 'CONFLICT'],
    [ConnectionError, 'CONNECTION_ERROR'],
    [ValidationError, 'VALIDATION_ERROR'],
    [InvalidTransitionError, 'INVALID_TRANSITION'],
  ] as const)('sets the correct name, code, and cause for %s', (ErrorType, code) => {
    const cause = new Error('driver failure');
    const error = new ErrorType('storage operation failed', { cause });

    expect(error).toBeInstanceOf(StorageError);
    expect(error.name).toBe(ErrorType.name);
    expect(error.code).toBe(code);
    expect(error.cause).toBe(cause);
  });
});
