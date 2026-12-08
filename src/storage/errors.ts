export type StorageErrorCode =
  | 'STORAGE_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'CONNECTION_ERROR'
  | 'VALIDATION_ERROR'
  | 'INVALID_TRANSITION'
  | 'UNSUPPORTED_ADAPTER';

export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(
    message: string,
    code: StorageErrorCode = 'STORAGE_ERROR',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export class NotFoundError extends StorageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'NOT_FOUND', options);
  }
}

export class ConflictError extends StorageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'CONFLICT', options);
  }
}

export class ConnectionError extends StorageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'CONNECTION_ERROR', options);
  }
}

export class ValidationError extends StorageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'VALIDATION_ERROR', options);
  }
}

/** The requested change is not allowed for the thread's current state (e.g. it is archived). */
export class InvalidTransitionError extends StorageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'INVALID_TRANSITION', options);
  }
}
