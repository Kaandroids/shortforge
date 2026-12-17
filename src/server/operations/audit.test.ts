import { beforeEach, describe, expect, it } from 'vitest';
import { captureLogger } from '../test/capture-logger.js';
import { audit, AUDIT_FIELDS } from './audit.js';
import { setLogger } from './logger.js';

let lines: Record<string, unknown>[];

beforeEach(() => {
  const captured = captureLogger();
  lines = captured.lines;
  setLogger(captured.logger);
});

describe('audit', () => {
  it('writes one info line with the event, the actor and the allowed fields', () => {
    audit(
      'link.created',
      { id: 'u1', username: 'ada' },
      { linkId: 7, keyword: 'abc', dryRun: false },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 30,
      msg: 'audit',
      event: 'link.created',
      actorId: 'u1',
      actorUsername: 'ada',
      linkId: 7,
      keyword: 'abc',
      dryRun: false,
    });
  });

  it('logs a failed sign-in with no username and no actor fields', () => {
    audit('session.login_failed', null, { username: 'typed-password-probe', reason: 'invalid' });
    const line = lines[0] ?? {};
    expect(line).toMatchObject({ event: 'session.login_failed', reason: 'invalid' });
    expect(line).not.toHaveProperty('actorId');
    expect(line).not.toHaveProperty('actorUsername');
    expect(JSON.stringify(line)).not.toContain('typed-password-probe');
  });

  it('drops fields that are not on the list and values that are not primitives', () => {
    audit('x.y', null, {
      url: 'https://example.com/long',
      password: 'p',
      userId: { nested: true },
      keyId: [1],
      count: Number.NaN,
      keyName: 'kept',
      err: new Error('no'),
    });
    expect(lines[0]).toMatchObject({ keyName: 'kept' });
    for (const name of ['url', 'password', 'userId', 'keyId', 'count', 'err']) {
      expect(lines[0]).not.toHaveProperty(name);
    }
  });

  it('cuts text to 200 characters', () => {
    audit('x.y', null, { reason: 'a'.repeat(500) });
    expect(lines[0]?.['reason']).toBe('a'.repeat(200));
  });

  it('accepts the importer fields', () => {
    const importer = [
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
    ];
    const fields = Object.fromEntries(importer.map((name, index) => [name, index]));
    audit('import.finished', null, fields);
    for (const name of importer) expect(lines[0]).toHaveProperty(name);
    for (const name of importer) expect(AUDIT_FIELDS).toContain(name);
  });

  it('keeps the link edit flags and drops the long URL and the title', () => {
    audit('link.updated', null, {
      linkId: 4,
      keyword: 'k',
      previousKeyword: 'j',
      urlChanged: true,
      titleChanged: false,
      url: 'https://example.test/x',
      title: 'T',
    });
    expect(lines[0]).toMatchObject({ urlChanged: true, titleChanged: false, previousKeyword: 'j' });
    expect(lines[0]).not.toHaveProperty('url');
    expect(lines[0]).not.toHaveProperty('title');
  });

  it('does not let a field overwrite the event', () => {
    audit('real.event', null, { event: 'forged', constructor: 'x' });
    expect(lines[0]?.['event']).toBe('real.event');
  });
});
