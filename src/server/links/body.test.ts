import { describe, expect, it } from 'vitest';
import { linkSchema } from '../../shared/links.js';
import { shortUrlFor, toLinkBody } from './body.js';
import type { LinkRecord } from './record.js';

const record: LinkRecord = {
  id: 7,
  keyword: 'abc',
  url: 'https://example.com/€',
  title: 'T',
  clickCount: 3,
  createdAt: new Date('2026-02-03T04:05:06.000Z'),
  updatedAt: new Date('2026-02-03T04:05:07.000Z'),
  createdBy: '5b0b3d57-0a53-4a43-9e49-1a8e1f5c8a11',
};

describe('toLinkBody', () => {
  it('builds the short URL on the server and the creator from the names', () => {
    const body = toLinkBody(record, 'https://sho.rt', new Map([[record.createdBy ?? '', 'alice']]));
    expect(linkSchema.parse(body)).toEqual(body);
    expect(body).toEqual({
      id: 7,
      keyword: 'abc',
      url: 'https://example.com/€',
      title: 'T',
      shortUrl: 'https://sho.rt/abc',
      clickCount: 3,
      createdAt: '2026-02-03T04:05:06.000Z',
      updatedAt: '2026-02-03T04:05:07.000Z',
      createdBy: { id: '5b0b3d57-0a53-4a43-9e49-1a8e1f5c8a11', username: 'alice' },
    });
  });

  it('gives a null creator for the operator and for a creator with no user left', () => {
    expect(toLinkBody({ ...record, createdBy: null }, 'https://sho.rt', new Map()).createdBy).toBe(
      null,
    );
    expect(toLinkBody(record, 'https://sho.rt', new Map()).createdBy).toBe(null);
  });

  it('has no IP address or user agent member', () => {
    const keys = Object.keys(toLinkBody(record, 'https://sho.rt', new Map()));
    expect(keys.filter((key) => /ip|agent/i.test(key))).toEqual([]);
  });
});

describe('shortUrlFor', () => {
  it('joins the public address and the keyword', () => {
    expect(shortUrlFor('http://localhost:3000', 'a-b_C')).toBe('http://localhost:3000/a-b_C');
  });
});
