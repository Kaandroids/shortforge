import { t } from '../../shared/strings.js';
import { getLogger } from './logger.js';

export interface AuditActor {
  id: string;
  username: string;
}

/** Who does a thing and in which request; passed to functions that write audit events. */
export interface AuditContext {
  actor: AuditActor | null;
  requestId?: string;
}

/**
 * The fields an audit event may carry. Everything else is dropped silently. `username` is not on
 * the list: a failed sign-in must not log what was typed into that field.
 */
export const AUDIT_FIELDS = [
  'requestId',
  'userId',
  'targetUserId',
  'targetUsername',
  'keyId',
  'keyName',
  'linkId',
  'keyword',
  'previousKeyword',
  'urlChanged',
  'titleChanged',
  'count',
  'apiKeysRevoked',
  'reason',
  // importer
  'dryRun',
  'status',
  'errorCode',
  'linksRead',
  'linksImported',
  'linksRenamed',
  'linksSkipped',
  'clicksEvents',
  'clicksDaily',
  'clicksOrphan',
  'durationMs',
] as const;

const maxTextLength = 200;

/** Writes one `info` line for the event. A `null` actor leaves the actor fields out. */
export function audit(
  event: string,
  actor: AuditActor | null,
  fields: Record<string, unknown> = {},
): void {
  const kept: Record<string, string | number | boolean> = {};
  for (const name of AUDIT_FIELDS) {
    if (!Object.hasOwn(fields, name)) continue;
    const value = fields[name];
    if (typeof value === 'string') kept[name] = value.slice(0, maxTextLength);
    else if (typeof value === 'number' && Number.isFinite(value)) kept[name] = value;
    else if (typeof value === 'boolean') kept[name] = value;
  }
  const line =
    actor === null
      ? { event, ...kept }
      : {
          event,
          actorId: actor.id.slice(0, maxTextLength),
          actorUsername: actor.username.slice(0, maxTextLength),
          ...kept,
        };
  getLogger().info(line, t('logger.audit'));
}
