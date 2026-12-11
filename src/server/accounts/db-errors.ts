const maxCauseDepth = 10;

/**
 * True when the error, or one of its causes, is a PostgreSQL unique violation (23505) of the
 * named constraint. Drizzle wraps the driver error, so the cause chain is walked.
 */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null || seen.has(current)) return false;
    seen.add(current);
    const fields = current as { code?: unknown; constraint?: unknown };
    if (fields.code === '23505' && fields.constraint === constraint) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}
