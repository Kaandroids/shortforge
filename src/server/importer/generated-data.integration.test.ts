import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { importDeps, runImportForTest } from '../test/import.js';
import { fixtureCountries } from '../test/stats.js';
import {
  createYourlsFixture,
  describeEngines,
  generateYourlsData,
  type YourlsFixture,
} from '../test/yourls.js';
import { runMigrations, setLogger } from '../operations/index.js';

// The release check imports data of generateYourlsData through the image and compares the report
// with the numbers the generator expects. This runs the same comparison on a smaller size against
// the importer itself, so that a disagreement shows up in CI and not first at release time.

const NOW = new Date('2026-12-17T12:00:00Z');
const data = generateYourlsData(3, { links: 600, clicks: 6000, days: 400 }, { now: NOW });

/** The number on the line that starts with `label`. */
function figure(report: string, label: string): number {
  const found = new RegExp(`^${label}\\s+([\\d,]+)`, 'm').exec(report);
  if (found?.[1] === undefined) throw new Error(`no line ${label}`);
  return Number(found[1].replaceAll(',', ''));
}

describeEngines(
  'the import of generated YOURLS data on $name',
  (engine) => {
    let testDb: TestDatabase;
    let fixture: YourlsFixture;
    let owner: string;
    const captured = captureLogger();

    beforeAll(async () => {
      testDb = await createTestDatabase();
      setLogger(captured.logger);
      await runMigrations(testDb.database.pool, { log: captured.logger });
      owner = (await createTestUser(testDb.database.db, { passwords: fakePasswords() })).username;
      fixture = await createYourlsFixture(engine, { links: data.links, clicks: data.clicks });
    }, 120_000);
    afterAll(async () => {
      await fixture?.drop();
      await testDb?.drop();
    });

    it('reports exactly the numbers the generator expects', { timeout: 300_000 }, async () => {
      const result = await runImportForTest(
        ['--owner', owner],
        importDeps({
          db: testDb.database.db,
          config: testConfig({
            PUBLIC_URL: 'http://localhost',
            DATABASE_URL: testDb.url,
            CLICK_RETENTION_DAYS: '180',
          }),
          log: captured.logger,
          countries: fixtureCountries(),
          now: () => new Date(NOW),
        }),
        { YOURLS_MYSQL_URL: fixture.url, YOURLS_MYSQL_PASSWORD: fixture.password },
      );
      expect(result.code).toBe(0);
      const { expected } = data;
      const report = result.stdout;
      expect({
        linksRead: figure(report, 'Links read'),
        linksImported: figure(report, 'Links imported'),
        linksSkipped: figure(report, 'Links skipped'),
        clicksEvents: figure(report, 'Clicks imported as events'),
        clicksDaily: figure(report, 'Clicks folded into daily counts'),
        clicksTotalsOnly: figure(report, 'Clicks only in link totals'),
        clicksSkippedLinks: figure(report, 'Clicks of skipped links'),
        clicksOrphan: figure(report, 'Orphan clicks'),
        totalsRaised: figure(report, 'Totals raised above YOURLS'),
      }).toEqual({
        linksRead: expected.linksRead,
        linksImported: expected.linksImported,
        linksSkipped: expected.linksSkipped,
        clicksEvents: expected.clicksEvents,
        clicksDaily: expected.clicksDaily,
        clicksTotalsOnly: expected.clicksTotalsOnly,
        clicksSkippedLinks: expected.clicksSkippedLinks,
        clicksOrphan: expected.clicksOrphan,
        totalsRaised: expected.totalsRaised,
      });
      expect(report).toMatch(
        new RegExp(
          `^Links skipped\\s+${expected.linksSkipped}\\s+url_scheme ${expected.linksSkipped}$`,
          'm',
        ),
      );
      expect(report).not.toContain('renamed');
    });
  },
  skipWithoutDatabase,
);
