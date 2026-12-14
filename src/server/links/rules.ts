import { ProblemError } from '../../shared/problem.js';
import type { RefusalCode } from '../../shared/links.js';
import { t, type StringKey } from '../../shared/strings.js';

function fieldOf(code: RefusalCode): 'url' | 'keyword' | 'title' {
  if (code.startsWith('keyword_')) return 'keyword';
  if (code === 'title_too_long') return 'title';
  return 'url';
}

/**
 * A rule that a link breaks, with its stable code. A 400 `validation` error, or a 409 `conflict`
 * for a taken keyword or URL; its one field error has the bare field name.
 */
export class LinkRefusal extends ProblemError {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: StringKey) {
    const conflict = code === 'keyword_taken' || code === 'url_taken';
    super(conflict ? 'conflict' : 'validation', {
      errors: [{ field: fieldOf(code), message: t(message) }],
    });
    this.name = 'LinkRefusal';
    this.code = code;
  }
}

export type { RefusalCode };
