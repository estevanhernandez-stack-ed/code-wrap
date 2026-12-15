import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/** Where an installed Chrome, Edge or Chromium lives, best first. Chrome and Edge can make an mp4. */
export function browserPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (platform === 'win32') {
    const bases = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((b): b is string => !!b);
    return ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'Chromium\\Application\\chrome.exe']
      .flatMap((p) => bases.map((b) => `${b}\\${p}`));
  }
  if (platform === 'darwin') return ['Google Chrome', 'Microsoft Edge', 'Chromium']
    .flatMap((n) => ['/Applications', `${home}/Applications`].map((d) => `${d}/${n}.app/Contents/MacOS/${n}`));
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'microsoft-edge-stable', 'chromium', 'chromium-browser']
    .flatMap((n) => dirs.map((d) => join(d, n)));
}
export const findBrowser = (exists: (p: string) => boolean = existsSync, paths = browserPaths()): string | undefined => paths.find(exists);

/** A hidden browser on one local page, in a throwaway profile: it never sees the user's tabs, logins or extensions. */
export function hiddenBrowser(bin: string, url: string): { child: ChildProcess; close: () => Promise<void> } {
  const profile = mkdtempSync(join(tmpdir(), 'cw-browser-'));
  const child = spawn(bin, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--mute-audio',
    '--window-size=1200,2000', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking',
    '--disable-default-apps', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', url], { stdio: 'ignore', windowsHide: true });
  const gone = new Promise<void>((ok) => { child.once('exit', () => ok()); child.once('error', () => ok()); });
  const kill = () => { child.kill(); };
  process.once('exit', kill);
  // A cancelled run must not leave a browser nobody can see. Exiting runs the line above.
  const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  const stop = () => process.exit(130);
  for (const s of SIGNALS) process.once(s, stop);
  return { child, close: async () => {
    kill();
    await Promise.race([gone, new Promise((ok) => setTimeout(ok, 5000).unref())]);
    process.removeListener('exit', kill);
    for (const s of SIGNALS) process.removeListener(s, stop);
    // The browser can hold a file a moment after it exits. A folder left in temp is harmless.
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left in temp */ }
  } };
}
