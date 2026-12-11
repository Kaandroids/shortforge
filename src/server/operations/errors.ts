/** Thrown when startup stopped because a signal arrived. */
export class StartupAborted extends Error {
  constructor() {
    super('startup aborted');
    this.name = 'StartupAborted';
  }
}

/** A startup failure whose message is written for the operator and safe to log. */
export class StartupError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StartupError';
  }
}
