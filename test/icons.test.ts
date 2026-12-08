import { it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect } from '../src/collect.js';
import { crunchFile, main } from '../src/cli.js';
import { readIconMap, writeIconMap } from '../src/names.js';
import { findIcon, iconDataUrl, ICON_CANDIDATES } from '../src/icons.js';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { pseudonym } from '../src/pseudonym.js';
import { tinyPng } from './helpers/png.js';
import { projectMark } from '../page/cards.js';
import type { Config } from '../src/config.js';

afterEach(() => { vi.unstubAllEnvs(); });
const mk = () => mkdtempSync(join(tmpdir(), 'cw-icon-'));
const cfg = (roots: string[], over: Partial<Config> = {}): Config =>
  ({ roots, configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} }, ...over });
const empty = { claude: [], codex: [], antigravity: null, gemini: null };
const commit1 = { at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(3) } };

// ---- collect ----

it('collect: a personal repo with logo.png lands in icons.json under its project id', async () => {
  const t = mk();
  const repo = makeRepo(join(t, 'repos', 'demo-app'), [commit1]);
  writeFileSync(join(repo, 'logo.png'), tinyPng());
  const iconsPath = join(t, 'home', 'icons.json');
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg([join(t, 'repos')]), iconsPath });
  const id = (f.events.find((e) => 'project' in e) as { project: { id: string } }).project.id;
  const map = readIconMap(iconsPath);
  expect(Object.keys(map)).toEqual([id]);
  expect(map[id]).toEqual({ path: join(repo, 'logo.png'), root: repo });
  // Events files carry no icon data and no paths.
  expect(JSON.stringify(f)).not.toContain('logo.png');
});

it('collect: a work repo with a logo never gets an entry, and an id that turns work is removed', async () => {
  const t = mk();
  const repo = makeRepo(join(t, 'repos', 'acme-thing'), [commit1]);
  writeFileSync(join(repo, 'logo.png'), tinyPng());
  const iconsPath = join(t, 'home', 'icons.json');
  const run = (tag?: 'work') => collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], iconsPath,
    cfg: cfg([join(t, 'repos')], tag ? { tags: { folders: {}, repos: { 'acme-thing': tag } } } : {}) });
  const personal = await run();
  const id = (personal.events.find((e) => 'project' in e) as { project: { id: string } }).project.id;
  expect(Object.keys(readIconMap(iconsPath))).toEqual([id]);
  await run('work');
  expect(readIconMap(iconsPath)).toEqual({});
  const fresh = join(t, 'home2', 'icons.json');
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], iconsPath: fresh,
    cfg: cfg([join(t, 'repos')], { tags: { folders: {}, repos: { 'acme-thing': 'work' } } }) });
  expect(existsSync(fresh)).toBe(false);
});

it('collect: no iconsPath writes nothing; icons.json is separate from --keep-names', async () => {
  const t = mk();
  const repo = makeRepo(join(t, 'repos', 'demo-app'), [commit1]);
  writeFileSync(join(repo, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const iconsPath = join(t, 'home', 'icons.json');
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg([join(t, 'repos')]) });
  expect(existsSync(iconsPath)).toBe(false);
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg([join(t, 'repos')]), iconsPath, keepNames: true });
  expect(Object.values(readIconMap(iconsPath)).map((e) => e.path)).toEqual([join(repo, 'icon.svg')]);
});

it('findIcon: fixed order, regular files only, symlinks out of the repo are skipped', () => {
  const t = mk();
  const repo = join(t, 'repo');
  mkdirSync(join(repo, 'public'), { recursive: true });
  writeFileSync(join(repo, 'public', 'favicon.png'), 'x');
  writeFileSync(join(repo, 'favicon.ico'), 'x');
  expect(findIcon(repo)).toBe(join(repo, 'favicon.ico'));          // earlier in the list than public/favicon.png
  mkdirSync(join(repo, 'logo.png'));                                // a directory is not a regular file
  expect(findIcon(repo)).toBe(join(repo, 'favicon.ico'));
  expect(ICON_CANDIDATES.slice(0, 3)).toEqual(['icon.png', 'logo.png', 'logo.svg']);
  const outside = join(t, 'secret.png');
  writeFileSync(outside, tinyPng());
  const repo2 = join(t, 'repo2');
  mkdirSync(repo2);
  try { symlinkSync(outside, join(repo2, 'icon.png')); } catch { return; }   // no symlink right on this machine
  expect(findIcon(repo2)).toBeUndefined();
});

// ---- crunch ----

const proj = (id: string, name: string, tag: string) => ({ id, name, tag });
const turns = (p: { id: string; name: string; tag: string }) => ['10:00', '10:20'].map((h) =>
  ({ kind: 'turn', agent: 'claude', session: 's' + p.id, at: `2026-02-01T${h}:00.000Z`, project: p, prompt: true, tokensIn: 1, tokensOut: 1, key: p.id + h }));
const evFile = (d: string, events: unknown[]) => {
  const p = join(d, 'events.json');
  writeFileSync(p, JSON.stringify({ version: 1, host: 'x', year: 2026, generatedAt: '', sources: [], excluded: [], events }));
  return p;
};
const setup = (extra: { logo?: Buffer | string; name?: string } = {}) => {
  const d = mk();
  const logo = join(d, extra.name ?? 'logo.png');
  writeFileSync(logo, extra.logo ?? tinyPng());
  const names = join(d, 'names.json');
  writeFileSync(names, JSON.stringify({ pp: 'demo-app' }));
  const icons = join(d, 'icons.json');
  const entry = { path: logo, root: d };
  writeIconMap({ pp: entry, ww: entry }, icons);
  const ev = evFile(d, [...turns(proj('pp', pseudonym('pp'), 'personal')), ...turns(proj('ww', 'a work project', 'work'))]);
  const run = (o: Record<string, unknown> = {}) =>
    JSON.parse(readFileSync(crunchFile(ev, { out: join(d, 'o.json'), tz: 'UTC', namesPaths: [names], iconsPath: icons, ...o }), 'utf8'));
  return { d, run, logo, names, icons, ev };
};

it('crunch: an unmasked personal project gets a data URL, the work project does not', () => {
  const r = setup().run();
  expect(Object.keys(r.projectIcons)).toEqual(['pp']);
  expect(r.projectIcons.pp).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
});

it('crunch: the same project with no names map (still masked) gets none', () => {
  expect(setup().run({ namesPaths: null }).projectIcons).toEqual({});
});

it('crunch: a work project gets none even when it is also personal elsewhere and icons.json has an entry', () => {
  const s = setup();
  // The same id seen as personal on another machine: unmasked by the map, but work wins.
  writeFileSync(s.ev, JSON.stringify({ version: 1, host: 'x', year: 2026, generatedAt: '', sources: [], excluded: [], events: [
    ...turns(proj('pp', pseudonym('pp'), 'personal')), ...turns(proj('ww', 'a work project', 'work')),
    ...turns(proj('ww', pseudonym('ww'), 'personal')).map((e) => ({ ...e, key: e.key + 'p' }))] }));
  writeFileSync(s.names, JSON.stringify({ pp: 'demo-app', ww: 'client-thing' }));
  const r = s.run();
  const top = r.cards.find((c: { id: string }) => c.id === 'projects').data.top as { project: { id: string } }[];
  expect(top.map((t) => t.project.id)).toContain('ww');   // the work id is on a card, so only the guard keeps its icon out
  expect(r.projectIcons.ww).toBeUndefined();
  expect(Object.keys(r.projectIcons)).toEqual(['pp']);
});

it('crunch: an excluded id with a hand-written icons.json entry gets no icon', () => {
  const s = setup();
  writeFileSync(s.names, JSON.stringify({ pp: 'demo-app', xx: 'hidden' }));
  writeIconMap({ xx: { path: s.logo, root: s.d } }, s.icons);
  writeFileSync(s.ev, JSON.stringify({ version: 1, host: 'x', year: 2026, generatedAt: '', sources: [], excluded: ['xx'], events: [
    ...turns(proj('pp', pseudonym('pp'), 'personal')), ...turns(proj('xx', 'hidden', 'excluded'))] }));
  expect(Object.keys(s.run().projectIcons)).toEqual(['pp']);
});

it('crunch: an entry whose file is outside its recorded root, or an old bare-path entry, is skipped', () => {
  const s = setup();
  const elsewhere = join(mk(), 'repo');
  mkdirSync(elsewhere);
  writeIconMap({ pp: { path: s.logo, root: elsewhere } }, s.icons);
  expect(s.run().projectIcons).toEqual({});
  writeFileSync(s.icons, JSON.stringify({ pp: s.logo }));   // pre-fix shape: a bare path cannot be verified
  expect(readIconMap(s.icons)).toEqual({});
  expect(s.run().projectIcons).toEqual({});
});

it('crunch: a symlink in icons.json that resolves outside its repo root is skipped', () => {
  const s = setup();
  const root = join(s.d, 'repo');
  mkdirSync(root);
  const outside = join(s.d, 'outside.png');
  writeFileSync(outside, tinyPng());
  const link = join(root, 'logo.png');
  try { symlinkSync(outside, link); } catch { return; }   // no symlink right on this machine: the outside-root test above still covers the check
  writeIconMap({ pp: { path: link, root } }, s.icons);
  expect(s.run().projectIcons).toEqual({});
});

it('crunch: a 300 KB file is skipped', () => {
  expect(setup({ logo: Buffer.concat([tinyPng(), Buffer.alloc(300 * 1024)]) }).run().projectIcons).toEqual({});
});

it('crunch: a .png holding SVG text is skipped, and so is a .svg holding PNG bytes', () => {
  expect(setup({ logo: '<svg xmlns="http://www.w3.org/2000/svg"/>' }).run().projectIcons).toEqual({});
  expect(setup({ name: 'logo.svg' }).run().projectIcons).toEqual({});
});

it('crunch: svg with an xml prolog and ico headers are accepted by bytes and extension', () => {
  const svg = setup({ name: 'logo.svg', logo: '<?xml version="1.0"?>\n  <svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>' }).run();
  expect(svg.projectIcons.pp).toMatch(/^data:image\/svg\+xml;base64,/);
  const ico = setup({ name: 'favicon.ico', logo: Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]) }).run();
  expect(ico.projectIcons.pp).toMatch(/^data:image\/x-icon;base64,/);
  expect(iconDataUrl(join(mk(), 'missing.png'))).toBeUndefined();
});

it('crunch: no iconsPath, or a missing file, gives {} without throwing', () => {
  const s = setup();
  expect(s.run({ iconsPath: undefined }).projectIcons).toEqual({});
  expect(s.run({ iconsPath: join(s.d, 'nope.json') }).projectIcons).toEqual({});
  writeIconMap({ pp: { path: join(s.d, 'gone.png'), root: s.d } }, s.icons);
  expect(s.run().projectIcons).toEqual({});
});

it('CLI: crunch embeds icons from the local home, --no-icons gives {}, and the count prints only when > 0', async () => {
  const home = mk();
  for (const k of ['HOME', 'USERPROFILE', 'LOCALAPPDATA']) vi.stubEnv(k, home);
  const s = setup();
  mkdirSync(join(home, '.coding-wrapped'), { recursive: true });
  writeFileSync(join(home, '.coding-wrapped', 'names.json'), JSON.stringify({ pp: 'demo-app' }));
  writeIconMap({ pp: { path: s.logo, root: s.d } }, join(home, '.coding-wrapped', 'icons.json'));
  const out: string[] = [];
  const crunch = (...flags: string[]) => main(['crunch', s.ev, '--tz', 'UTC', '--out', join(s.d, 'cli.json'), ...flags], (x) => out.push(x));
  expect(await crunch()).toBe(0);
  expect(Object.keys(JSON.parse(readFileSync(join(s.d, 'cli.json'), 'utf8')).projectIcons)).toEqual(['pp']);
  expect(out.join('\n')).toContain('1 icon found');
  expect(out.join('\n')).not.toContain('1 icons found');
  out.length = 0;
  expect(await crunch('--no-icons')).toBe(0);
  expect(JSON.parse(readFileSync(join(s.d, 'cli.json'), 'utf8')).projectIcons).toEqual({});
  expect(out.join('\n')).not.toContain('icons found');
});

it('monogram: a stand-in name shows its adjective letter, a real name its first letter, work keeps the glyph', () => {
  const id = (x: string) => x;
  expect(projectMark({ id: 'a', name: 'Project Amber Falcon', tag: 'personal' }, id, {})).toContain('>A</span>');
  expect(projectMark({ id: 'b', name: 'Project Zero', tag: 'personal' }, id, {})).toContain('>P</span>');
  expect(projectMark({ id: 'c', name: 'lantern', tag: 'personal' }, id, {})).toContain('>L</span>');
  expect(projectMark({ id: 'd', name: 'a work project', tag: 'work' }, id, {})).toContain('pmark work');
  expect(projectMark({ id: 'e', name: '<b>', tag: 'personal' }, id, {})).toContain('>&lt;</span>');
});
