import { validate } from '@readme/openapi-parser';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestApp } from '../test/app.js';
import { testConfig } from '../test/config.js';
import { fixtureFeature, fixturePublicFeature } from '../test/fixture-routes.js';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

interface Operation {
  tags?: string[];
  security?: unknown[];
  requestBody?: unknown;
  responses: Record<string, { content?: Record<string, { schema?: unknown }> }>;
}
interface Document {
  openapi: string;
  info: { title: string; version: string };
  servers: { url: string }[];
  security: unknown[];
  tags: { name: string }[];
  components: {
    schemas: Record<string, unknown>;
    securitySchemes: Record<string, { name?: string }>;
  };
  paths: Record<string, Record<string, Operation>>;
}

async function fetchDocument(
  config = testConfig(),
): Promise<{ document: Document; headers: Record<string, unknown> }> {
  current = await buildTestApp({
    config,
    features: [fixtureFeature(), fixturePublicFeature()],
  });
  const response = await current.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
  expect(response.statusCode).toBe(200);
  return { document: response.json<Document>(), headers: response.headers };
}

describe('the OpenAPI document', () => {
  it('is public, JSON, and valid OpenAPI 3.1', async () => {
    const { document, headers } = await fetchDocument();
    expect(headers['content-type']).toBe('application/json; charset=utf-8');
    expect(document.openapi).toBe('3.1.0');
    const result = await validate(structuredClone(document) as never);
    expect(result.valid).toBe(true);
  });

  it('carries the version, the server and both security schemes', async () => {
    const { document } = await fetchDocument();
    expect(document.info).toEqual({ title: 'Shortforge API', version: '1.2.3' });
    expect(document.servers).toEqual([{ url: 'http://localhost:3000/api/v1' }]);
    expect(document.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);
    expect(Object.keys(document.components.securitySchemes)).toEqual(['bearerAuth', 'cookieAuth']);
    expect(document.components.securitySchemes['cookieAuth']?.name).toBe('sf_session');
  });

  it('names the cookie with the __Host- prefix when PUBLIC_URL is https', async () => {
    const { document } = await fetchDocument(testConfig({ PUBLIC_URL: 'https://links.example' }));
    expect(document.components.securitySchemes['cookieAuth']?.name).toBe('__Host-sf_session');
    expect(document.servers).toEqual([{ url: 'https://links.example/api/v1' }]);
  });

  it('lists every route relative to the server, with the tag of its feature', async () => {
    const { document } = await fetchDocument();
    expect(Object.keys(document.paths).sort()).toEqual(
      [
        '/openapi.json',
        '/site',
        '/public/stats/{keyword}',
        '/shared-one',
        '/shared-two',
        '/things',
        '/things/{id}',
        '/numbered/{id}',
        '/conflict',
        '/whoami',
        '/limited',
        '/boom',
        '/leak',
        '/bad-shape',
        '/db',
        '/db-leak',
        '/paged',
      ].sort(),
    );
    expect(document.paths['/openapi.json']?.['get']?.tags).toEqual(['api']);
    const listed = document.tags.map((tag) => tag.name);
    expect(listed).toEqual(['api', 'fixtures', 'public-fixtures']);
    for (const operations of Object.values(document.paths)) {
      for (const operation of Object.values(operations)) {
        for (const tag of operation.tags ?? []) expect(listed).toContain(tag);
      }
    }
    expect(document.paths['/things']?.['post']?.tags).toEqual(['fixtures']);
    expect(document.paths['/site']?.['get']?.tags).toEqual(['public-fixtures']);
  });

  it('describes the schemas of a route and the Problem component', async () => {
    const { document } = await fetchDocument();
    expect(document.components.schemas['Problem']).toBeDefined();
    const create = document.paths['/things']?.['post'];
    expect(create?.requestBody).toBeDefined();
    expect(Object.keys(create?.responses ?? {})).toEqual(
      expect.arrayContaining(['201', '4XX', '5XX']),
    );
    const problem = create?.responses['4XX']?.content?.['application/problem+json']?.schema;
    expect(JSON.stringify(problem)).toContain('#/components/schemas/Problem');
  });

  it('lists every error response as application/problem+json with the Problem schema', async () => {
    const { document } = await fetchDocument();
    let seen = 0;
    for (const operations of Object.values(document.paths)) {
      for (const operation of Object.values(operations)) {
        for (const [status, response] of Object.entries(operation.responses)) {
          if (!/^[45]/.test(status)) continue;
          seen += 1;
          expect(Object.keys(response.content ?? {})).toEqual(['application/problem+json']);
          expect(JSON.stringify(response.content?.['application/problem+json']?.schema)).toContain(
            '#/components/schemas/Problem',
          );
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(Object.keys(document.paths['/conflict']?.['get']?.responses ?? {})).toContain('409');
  });

  it('marks public routes with no security and shows no request body for a body-less DELETE', async () => {
    const { document } = await fetchDocument();
    expect(document.paths['/site']?.['get']?.security).toEqual([]);
    expect(document.paths['/openapi.json']?.['get']?.security).toEqual([]);
    expect(document.paths['/things']?.['get']?.security).toBeUndefined();
    expect(document.paths['/things/{id}']?.['delete']?.requestBody).toBeUndefined();
  });

  it('hides the HEAD routes', async () => {
    const { document } = await fetchDocument();
    for (const operations of Object.values(document.paths)) {
      expect(Object.keys(operations)).not.toContain('head');
    }
    const head = await current?.app.inject({ method: 'HEAD', url: '/api/v1/site' });
    expect(head?.statusCode).toBe(200);
  });

  it('answers the same document twice', async () => {
    const { document } = await fetchDocument();
    const again = await current?.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(again?.json()).toEqual(document);
  });
});
