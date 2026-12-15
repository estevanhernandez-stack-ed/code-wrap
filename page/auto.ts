import type { WrappedReport } from '../src/crunch/types.js';
import { iconsFor, listedNames, nameMap, withPick, type ReviewResult } from './review.js';
import { zipCards } from './export.js';
import { recordVideo } from './video.js';

export interface Auto { token: string; theme: 'dark' | 'light'; names: boolean; video: boolean }

/** `code-wrap export` opens the page with its choices after the #. Any other visit has none. */
export function autoFrom(hash: string): Auto | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const token = q.get('auto');
  return token ? { token, theme: q.get('theme') === 'light' ? 'light' : 'dark', names: q.get('names') === '1', video: q.get('video') === '1' } : null;
}

/** What the review dialog would return: names hidden unless asked for, and never a decision title. */
export function autoResult(r: WrappedReport, showNames: boolean): ReviewResult {
  const revealed = new Set(showNames ? listedNames(r) : []);
  return { names: nameMap(r, revealed), icons: iconsFor(r, revealed), report: withPick(r, null), action: 'all' };
}

export async function runAuto(r: WrappedReport, a: Auto): Promise<void> {
  const post = async (kind: string, body: Blob | string = '') => {
    const res = await fetch(`./api/save/${kind}`, { method: 'POST', headers: { 'x-code-wrap-token': a.token }, body });
    if (!res.ok) throw new Error(`save ${res.status}`);
  };
  try {
    document.documentElement.dataset.theme = a.theme;
    const x = autoResult(r, a.names);
    await post('step-cards');
    await post('cards', await zipCards(x));
    if (a.video) {
      await post('step-video');
      const { blob, ext } = await recordVideo(x.report, x.names, undefined, { icons: x.icons });
      await post(ext, blob);
    }
    await post('done');
  } catch (e) {
    console.error('auto export', e instanceof Error ? e.name : typeof e);
    await post('error').catch(() => {});
  }
}
