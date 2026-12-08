import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fetchStore } from '../src/reach/store.js';
import { fetchSearch, dropCovered } from '../src/reach/search.js';
import { reachCard, collectReach, siteName } from '../src/reach/index.js';
import type { ReachFile } from '../src/reach/types.js';
import { crunchFile } from '../src/cli.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ENV = { STORE_TENANT_ID: 't', STORE_CLIENT_ID: 'c', STORE_CLIENT_SECRET: 'super-secret' };

it('reads Store installs by month and market across pages, and keeps the secret out of the result', async () => {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(String(url));
    if (url.includes('oauth2/token')) return json({ access_token: 'tok-123' });
    if (url.includes('/applications?')) return json({ value: [{ id: 'APP1', primaryName: 'Snappy' }, { id: 'APP2', primaryName: 'Quiet' }] });
    if (url.includes('APP1') && !url.includes('page2')) return json({ Value: [
      { applicationId: 'APP1', market: 'US', date: '2026-03-01', successfulInstallCount: 10 },
      { applicationId: 'APP1', market: 'GB', date: '2026-03-01', successfulInstallCount: 2 },
      { applicationId: 'APP1', market: 'US', date: '2025-12-01', successfulInstallCount: 99 }], '@nextLink': 'analytics/installs?applicationId=APP1&page2=1' });
    if (url.includes('page2')) return json({ Value: [{ applicationId: 'APP1', market: 'US', date: '2026-04-01', successfulInstallCount: 5 }] });
    return json({ Value: [] });
  }) as typeof fetch;
  const r = await fetchStore(2026, '2026-12-07', { fetch: f, env: ENV });
  expect(r.source).toEqual({ name: 'store', status: 'read' });
  expect(r.data!.apps[0]).toEqual({ id: 'APP1', name: 'Snappy', installs: 17, byMonth: { '2026-03': 12, '2026-04': 5 } });
  expect(r.data!.markets).toEqual({ US: 15, GB: 2 });
  expect(calls.some((c) => c.startsWith('https://manage.devcenter.microsoft.com/v1.0/my/analytics/installs?applicationId=APP1&page2'))).toBe(true);
  expect(JSON.stringify(r)).not.toMatch(/super-secret|tok-123/);
});

it('waits and retries when the Store throttles, then gives up after six tries', async () => {
  const waits: number[] = [];
  let n = 0;
  const f = (async (url: string) => {
    if (url.includes('oauth2/token')) return json({ access_token: 'tok' });
    if (url.includes('/applications?') && n++ < 2) return new Response('', { status: 429, headers: n === 1 ? { 'retry-after': '3' } : {} });
    if (url.includes('/applications?')) return json({ value: [] });
    return json({ Value: [] });
  }) as typeof fetch;
  const ok = await fetchStore(2026, '2026-12-07', { fetch: f, env: ENV, sleep: async (ms) => { waits.push(ms); } });
  expect(ok.source.status).toBe('read');
  expect(waits).toEqual([3000, 4000]);
  const always = (async (url: string) => url.includes('oauth2/token') ? json({ access_token: 'tok' }) : new Response('', { status: 429 })) as typeof fetch;
  const bad = await fetchStore(2026, '2026-12-07', { fetch: always, env: ENV, sleep: async () => {} });
  expect(bad.source).toEqual({ name: 'store', status: 'failed', error: 'HTTP 429' });
});

it('reports a missing Store credential as not-found and an HTTP refusal as failed, with no body', async () => {
  expect((await fetchStore(2026, '2026-12-07', { env: {} })).source.status).toBe('not-found');
  const r = await fetchStore(2026, '2026-12-07', { env: ENV, fetch: (async () => new Response('secret detail', { status: 401 })) as typeof fetch });
  expect(r.source).toEqual({ name: 'store', status: 'failed', error: 'HTTP 401' });
});

it('reads Search Console by month, skips unverified and covered properties, and filters the year', async () => {
  const asked: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/sites')) {
      expect((init!.headers as Record<string, string>)['x-goog-user-project']).toBe('proj');
      return json({ siteEntry: [{ siteUrl: 'sc-domain:example.dev', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.dev/', permissionLevel: 'siteOwner' }, { siteUrl: 'https://other.app/', permissionLevel: 'siteUnverifiedUser' }] });
    }
    asked.push(decodeURIComponent(String(url)));
    return json({ rows: [{ keys: ['2026-02-03'], clicks: 4, impressions: 100 }, { keys: ['2026-02-20'], clicks: 1, impressions: 50 },
      { keys: ['2025-12-31'], clicks: 9, impressions: 9 }] });
  }) as typeof fetch;
  const r = await fetchSearch(2026, '2026-12-07', { fetch: f, auth: () => ({ token: 'g-tok', quotaProject: 'proj' }) });
  expect(asked).toEqual(['https://www.googleapis.com/webmasters/v3/sites/sc-domain:example.dev/searchAnalytics/query']);
  expect(r.data!.sites).toEqual([{ site: 'sc-domain:example.dev', clicks: 5, impressions: 150, byMonth: { '2026-02': { clicks: 5, impressions: 150 } } }]);
  expect(JSON.stringify(r)).not.toContain('g-tok');
  expect((await fetchSearch(2026, '2026-12-07', { auth: () => undefined })).source.status).toBe('not-found');
});

it('drops URL-prefix properties under a domain property and names sites plainly', () => {
  expect(dropCovered(['sc-domain:a.dev', 'https://a.dev/', 'https://blog.a.dev/', 'https://b.dev/'])).toEqual(['sc-domain:a.dev', 'https://b.dev/']);
  expect(dropCovered(['sc-domain:a.dev', 'sc-domain:x.a.dev', 'sc-domain:ba.dev'])).toEqual(['sc-domain:a.dev', 'sc-domain:ba.dev']);
  expect(siteName('sc-domain:a.dev')).toBe('a.dev');
  expect(siteName('https://b.dev/')).toBe('b.dev');
});

const reach = (over: Partial<ReachFile> = {}): ReachFile => ({ version: 1, year: 2026, through: '2026-12-07', generatedAt: '', sources: [],
  store: { apps: [{ id: '1', name: 'Snappy', installs: 300, byMonth: { '2026-03': 200, '2026-11': 100 } }, { id: '2', name: 'Quiet', installs: 0, byMonth: {} }],
    markets: { US: 250, FR: 50 } },
  search: { sites: [{ site: 'sc-domain:a.dev', clicks: 42, impressions: 900, byMonth: {} }] }, ...over });

it('builds the reach card with counts-only narration, names listed for review, and none for a work report', () => {
  const rc = reachCard(reach(), 2026, 'all')!;
  expect(rc.card).toMatchObject({ id: 'reach', act: 'what', data: { installs: 300, appCount: 1, countries: 2, clicks: 42, impressions: 900 } });
  expect((rc.card.data.byMonth as number[])[2]).toBe(200);
  expect(rc.card.narration).toBe('300 Store installs across 2 countries, 42 clicks from search.');
  expect(rc.card.narration).not.toMatch(/Snappy|a\.dev/);
  expect(rc.names).toEqual(['Snappy', 'a.dev']);
  expect(reachCard(reach(), 2026, 'work')).toBeNull();
  expect(reachCard(reach(), 2025, 'all')).toBeNull();
  expect(reachCard(reach({ store: null, search: null }), 2026, 'all')).toBeNull();
});

it('crunch --reach puts the card before the archetype and lists its names', () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-reach-'));
  const ev = join(d, 'events.json');
  const project = { id: 'p', name: 'demo', tag: 'personal' };
  writeFileSync(ev, JSON.stringify({ version: 1, host: 'x', year: 2026, generatedAt: '', sources: [], excluded: [],
    events: [{ kind: 'commit', sha: 'a', at: '2026-02-01T10:00:00.000Z', project, added: 3, deleted: 0, excludedAsImport: false, files: 1 }] }));
  const rp = join(d, 'reach-2026.json');
  writeFileSync(rp, JSON.stringify(reach()));
  const r = JSON.parse(readFileSync(crunchFile(ev, { out: join(d, 'w.json'), tz: 'UTC', namesPaths: null, reachPath: rp }), 'utf8'));
  const ids = r.cards.map((c: { id: string }) => c.id);
  expect(ids).toContain('reach');
  const a = ids.indexOf('archetype'), s = ids.indexOf('share');
  if (a >= 0) expect(ids.indexOf('reach')).toBe(a - 1); else if (s >= 0) expect(ids.indexOf('reach')).toBe(s - 1);
  expect(r.names).toEqual(expect.arrayContaining(['Snappy', 'a.dev']));
  const none = JSON.parse(readFileSync(crunchFile(ev, { out: join(d, 'w2.json'), tz: 'UTC', namesPaths: null }), 'utf8'));
  expect(none.cards.map((c: { id: string }) => c.id)).not.toContain('reach');
});

it('collectReach runs with no credentials at all and says so per source', async () => {
  const r = await collectReach(2026, '2026-12-07', { env: {}, googleAuth: () => undefined });
  expect(r.sources).toEqual([{ name: 'store', status: 'not-found' }, { name: 'search-console', status: 'not-found' }]);
  expect(r.store).toBeNull();
  expect(r.search).toBeNull();
});
