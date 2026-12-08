import { readFileSync } from 'node:fs';
import type { ReachFile } from './types.js';
import type { Card, Scope } from '../crunch/types.js';
import { fetchStore, type Fetch } from './store.js';
import { fetchSearch, type GoogleAuth } from './search.js';

export type { ReachFile } from './types.js';

/** Fetches every reach source for the year, up to `through` (YYYY-MM-DD). A missing credential is a not-found row. */
export async function collectReach(year: number, through: string,
  o: { fetch?: Fetch; env?: NodeJS.ProcessEnv; googleAuth?: () => GoogleAuth | undefined; sites?: string[] } = {}): Promise<ReachFile> {
  const store = await fetchStore(year, through, { fetch: o.fetch, env: o.env });
  const search = await fetchSearch(year, through, { fetch: o.fetch, auth: o.googleAuth, only: o.sites });
  return { version: 1, year, through, generatedAt: new Date().toISOString(), sources: [store.source, search.source],
    store: store.data, search: search.data };
}

export function readReach(path: string): ReachFile {
  const r = JSON.parse(readFileSync(path, 'utf8')) as ReachFile;
  if (r.version !== 1 || typeof r.year !== 'number') throw new Error('not a reach file');
  return r;
}

const big = (n: number) => n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString('en-US');

/**
 * The reach card, or null when there is nothing to show. Store apps and sites are personal products, so a work
 * report gets no reach card. App and site names go in `names`, so the export review can hide them like any
 * project name. The narration carries counts only.
 */
export function reachCard(r: ReachFile, year: number, scope: Scope): { card: Card; names: string[] } | null {
  if (scope === 'work' || r.year !== year) return null;
  const apps = (r.store?.apps ?? []).filter((a) => a.installs > 0);
  const installs = apps.reduce((a, x) => a + x.installs, 0);
  const markets = Object.entries(r.store?.markets ?? {}).filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1]);
  const sites = (r.search?.sites ?? []).filter((s) => s.clicks > 0 || s.impressions > 0);
  const clicks = sites.reduce((a, s) => a + s.clicks, 0);
  const impressions = sites.reduce((a, s) => a + s.impressions, 0);
  if (!installs && !clicks && !impressions) return null;
  const byMonth = Array.from({ length: 12 }, (_, i) => {
    const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
    return apps.reduce((a, x) => a + (x.byMonth[ym] ?? 0), 0);
  });
  const parts = [installs ? `${big(installs)} Store installs${markets.length > 1 ? ` across ${markets.length} countries` : ''}` : '',
    clicks ? `${big(clicks)} clicks from search` : impressions ? `${big(impressions)} search impressions` : ''].filter(Boolean);
  const card: Card = { id: 'reach', act: 'what', narration: `${parts.join(', ')}.`,
    data: { installs, appCount: apps.length, apps: apps.slice(0, 3).map((a) => ({ name: a.name, installs: a.installs })),
      countries: markets.length, topMarkets: markets.slice(0, 3).map(([m, q]) => ({ market: m, installs: q })), byMonth,
      clicks, impressions, siteCount: sites.length, sites: sites.slice(0, 3).map((s) => ({ name: siteName(s.site), clicks: s.clicks })) } };
  return { card, names: [...apps.slice(0, 3).map((a) => a.name), ...sites.slice(0, 3).map((s) => siteName(s.site))] };
}

/** "sc-domain:626labs.dev" and "https://626labs.dev/" both read as "626labs.dev". */
export const siteName = (site: string) => site.replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
