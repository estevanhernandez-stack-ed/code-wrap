import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ReachSource, SearchSite } from './types.js';
import type { Fetch } from './store.js';

const API = 'https://www.googleapis.com/webmasters/v3';

/** gcloud's application-default credentials file: where `gcloud auth application-default login` writes it. */
export function adcPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.GOOGLE_APPLICATION_CREDENTIALS) return env.GOOGLE_APPLICATION_CREDENTIALS;
  return process.platform === 'win32' ? join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'gcloud', 'application_default_credentials.json')
    : join(homedir(), '.config', 'gcloud', 'application_default_credentials.json');
}

export interface GoogleAuth { token: string; quotaProject?: string }

/** An access token from the application-default login, or undefined when there is none. Never printed or written. */
export function adcToken(env: NodeJS.ProcessEnv = process.env): GoogleAuth | undefined {
  const file = adcPath(env);
  if (!existsSync(file)) return undefined;
  let quotaProject: string | undefined;
  try { quotaProject = (JSON.parse(readFileSync(file, 'utf8')) as { quota_project_id?: string }).quota_project_id; } catch { /* still try the token */ }
  const r = spawnSync('gcloud', ['auth', 'application-default', 'print-access-token'], { encoding: 'utf8', shell: process.platform === 'win32', timeout: 60_000 });
  const token = r.status === 0 ? r.stdout.trim() : '';
  return token ? { token, quotaProject } : undefined;
}

/**
 * Google Search Console clicks and impressions, by month, for every verified property, or for the ones named in
 * `only`. Search Console keeps 16 months, so a whole year is there to read in December. A domain property
 * (sc-domain:x) already holds every URL-prefix property and subdomain property under that domain, so those are skipped to avoid counting
 * the same click twice.
 */
export async function fetchSearch(year: number, through: string,
  o: { fetch?: Fetch; auth?: () => GoogleAuth | undefined; only?: string[] } = {}):
  Promise<{ source: ReachSource; data: { sites: SearchSite[] } | null }> {
  const f = o.fetch ?? fetch;
  const auth = (o.auth ?? adcToken)();
  if (!auth) return { source: { name: 'search-console', status: 'not-found' }, data: null };
  const headers: Record<string, string> = { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' };
  if (auth.quotaProject) headers['x-goog-user-project'] = auth.quotaProject;
  try {
    const r = await f(`${API}/sites`, { headers });
    if (!r.ok) return fail(`HTTP ${r.status}`);
    const entries = ((await r.json() as { siteEntry?: { siteUrl: string; permissionLevel: string }[] }).siteEntry ?? [])
      .filter((s) => s.permissionLevel !== 'siteUnverifiedUser').map((s) => s.siteUrl);
    let urls = o.only?.length ? entries.filter((u) => o.only!.includes(u)) : entries;
    urls = dropCovered(urls);
    const sites: SearchSite[] = [];
    for (const site of urls) {
      const q = await f(`${API}/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers,
        body: JSON.stringify({ startDate: `${year}-01-01`, endDate: through, dimensions: ['date'], rowLimit: 25000 }) });
      if (!q.ok) return fail(`HTTP ${q.status}`);
      const rows = ((await q.json()) as { rows?: { keys: string[]; clicks: number; impressions: number }[] }).rows ?? [];
      const s: SearchSite = { site, clicks: 0, impressions: 0, byMonth: {} };
      for (const row of rows) {
        const ym = row.keys[0]?.slice(0, 7);
        if (!ym?.startsWith(String(year))) continue;
        const m = (s.byMonth[ym] ??= { clicks: 0, impressions: 0 });
        m.clicks += row.clicks; m.impressions += row.impressions;
        s.clicks += row.clicks; s.impressions += row.impressions;
      }
      sites.push(s);
    }
    sites.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
    return { source: { name: 'search-console', status: 'read' }, data: { sites } };
  } catch (e) { return fail((e as Error).constructor.name); }
}

const fail = (error: string) => ({ source: { name: 'search-console' as const, status: 'failed' as const, error }, data: null });

/** Drops properties a domain property in the same list already holds: URL-prefix properties on its host or a
 *  subdomain, and domain properties for its subdomains (sc-domain:a.dev covers sc-domain:blog.a.dev). */
export function dropCovered(urls: string[]): string[] {
  const domains = urls.filter((u) => u.startsWith('sc-domain:')).map((u) => u.slice('sc-domain:'.length).toLowerCase());
  return urls.filter((u) => {
    if (u.startsWith('sc-domain:')) {
      const me = u.slice('sc-domain:'.length).toLowerCase();
      return !domains.some((d) => me.endsWith(`.${d}`));
    }
    let host: string;
    try { host = new URL(u).hostname.toLowerCase(); } catch { return true; }
    return !domains.some((d) => host === d || host.endsWith(`.${d}`));
  });
}
