/**
 * Reach: what the year's work did out in the world. Store installs and search traffic, fetched on one machine
 * with that machine's credentials. A reach file is separate from events files on purpose: it is not per machine,
 * so it is never merged, and it never travels in a shared folder. Counts only; no credential is ever written.
 */
export interface ReachSource {
  name: 'store' | 'search-console';
  status: 'read' | 'not-found' | 'failed';
  error?: string;             // a short reason (HTTP status or error class), never a token or a response body
}

export interface StoreApp { id: string; name: string; installs: number; byMonth: Record<string, number> }   // YYYY-MM

export interface SearchSite { site: string; clicks: number; impressions: number;
  byMonth: Record<string, { clicks: number; impressions: number }> }

export interface ReachFile {
  version: 1;
  year: number;
  through: string;            // YYYY-MM-DD, the last day asked for
  generatedAt: string;
  sources: ReachSource[];
  store: { apps: StoreApp[]; markets: Record<string, number> } | null;      // markets: two-letter code -> installs
  search: { sites: SearchSite[] } | null;
}
