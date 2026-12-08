import type { ReachSource, StoreApp } from './types.js';

export type Fetch = typeof fetch;
const BASE = 'https://manage.devcenter.microsoft.com/v1.0/my';
const ENV = ['STORE_TENANT_ID', 'STORE_CLIENT_ID', 'STORE_CLIENT_SECRET'] as const;

class HttpError extends Error { constructor(public status: number) { super(`HTTP ${status}`); } }

/**
 * Microsoft Store installs for every app on the account, by month and by market. This is Partner Center's installs
 * report (successful installs, the number its dashboard shows), not acquisitions: acquisitions count each account
 * once, so they read about half the installs (RoRoRo 2026: 4,772 acquisitions, 9,924 installs).
 * Uses the same Azure AD application as the store listing console: three environment variables, a client-credentials
 * token from the v1 endpoint (it takes `resource`, not `scope`). Read only. The token is held in memory and never
 * printed or written.
 */
export async function fetchStore(year: number, through: string, o: { fetch?: Fetch; env?: NodeJS.ProcessEnv; sleep?: (ms: number) => Promise<void> } = {}):
  Promise<{ source: ReachSource; data: { apps: StoreApp[]; markets: Record<string, number> } | null }> {
  const f = o.fetch ?? fetch;
  const env = o.env ?? process.env;
  if (ENV.some((k) => !env[k])) return { source: { name: 'store', status: 'not-found' }, data: null };
  try {
    const tok = await token(f, env);
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
    // The analytics API throttles quickly (429). Wait as told by Retry-After, else back off, up to six tries.
    const get = async (url: string): Promise<any> => {
      for (let i = 0; ; i++) {
        const r = await f(url, { headers: { authorization: `Bearer ${tok}` } });
        if (r.ok) return r.json();
        if ((r.status !== 429 && r.status < 500) || i >= 5) throw new HttpError(r.status);
        const after = Number(r.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : Math.min(2 ** i * 2000, 30_000));
      }
    };
    const list = await get(`${BASE}/applications?top=100`);
    const apps: StoreApp[] = [];
    const markets: Record<string, number> = {};
    for (const a of (list.value ?? []) as { id: string; primaryName?: string }[]) {
      const app: StoreApp = { id: a.id, name: a.primaryName ?? a.id, installs: 0, byMonth: {} };
      // groupby date,market gives daily rows with a date; without date in groupby the report returns date null.
      let url: string | undefined = `${BASE}/analytics/installs?applicationId=${encodeURIComponent(a.id)}`
        + `&startDate=${year}-01-01&endDate=${through}&aggregationLevel=day&groupby=date,market&top=10000`;
      while (url) {
        const page = await get(url);
        for (const row of (page.Value ?? []) as { date?: string | null; market?: string | null; successfulInstallCount?: number }[]) {
          const q = Number(row.successfulInstallCount) || 0;
          if (!q || !row.date?.startsWith(String(year))) continue;
          const ym = row.date.slice(0, 7);
          app.installs += q;
          app.byMonth[ym] = (app.byMonth[ym] ?? 0) + q;
          if (row.market) markets[row.market] = (markets[row.market] ?? 0) + q;
        }
        const next = page['@nextLink'] as string | undefined;
        url = next ? (next.startsWith('http') ? next : `${BASE}/${next.replace(/^\/+/, '')}`) : undefined;
      }
      apps.push(app);
    }
    apps.sort((x, y) => y.installs - x.installs);
    return { source: { name: 'store', status: 'read' }, data: { apps, markets } };
  } catch (e) {
    return { source: { name: 'store', status: 'failed', error: e instanceof HttpError ? e.message : (e as Error).constructor.name }, data: null };
  }
}

async function token(f: Fetch, env: NodeJS.ProcessEnv): Promise<string> {
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: env.STORE_CLIENT_ID!,
    client_secret: env.STORE_CLIENT_SECRET!, resource: 'https://manage.devcenter.microsoft.com' });
  const r = await f(`https://login.microsoftonline.com/${encodeURIComponent(env.STORE_TENANT_ID!)}/oauth2/token`,
    { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new HttpError(r.status);
  const j = await r.json() as { access_token?: string };
  if (!j.access_token) throw new Error('no token');
  return j.access_token;
}
