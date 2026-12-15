#!/usr/bin/env node
// Gathers what the review board looks at, so every seat judges the same facts on every machine.
// Read-only outside --out. No dependencies. Anything it cannot read is recorded as unavailable, never as zero.
//
//   node .claude/skills/review-board/evidence.mjs --out <run folder> [--cards <dir>] [--report <file>] [--events <file>]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const { values: v } = parseArgs({ options: { out: { type: 'string' }, cards: { type: 'string' }, report: { type: 'string' }, events: { type: 'string' } } });
if (!v.out) { console.error('Pass --out <run folder>.'); process.exit(2); }
const OUT = resolve(v.out);
mkdirSync(join(OUT, 'seats'), { recursive: true });

const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
const slug = /github\.com\/([^/]+\/[^/.]+)/.exec(pkg.repository?.url ?? '')?.[1];
// Other "year with your agents" packages on npm. Edit the list as the field changes.
const RIVALS = ['wrapped-agents', 'agnost-wrapped', 'ai-wrapped-year', 'saktum', 'coding-wrapped'];

const unavailable = (why) => ({ unavailable: String(why).split('\n')[0].slice(0, 200) });
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6, ...opts });
const gh = (path) => { try { return JSON.parse(run('gh', ['api', path])); } catch (e) { return unavailable(e.stderr || e.message); } };
const npm = async (url) => { try { const r = await fetch(url); return r.ok ? await r.json() : unavailable(`HTTP ${r.status}`); } catch (e) { return unavailable(e.message); } };
const has = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0;
const ls = (d) => { try { return readdirSync(d).map((n) => join(d, n)); } catch { return []; } };
const newest = (paths) => paths.filter((p) => existsSync(p)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

// ---------- Outside signal ----------
const pick = (o, keys) => o.unavailable ? o : Object.fromEntries(keys.map((k) => [k, o[k]]));
const signal = { readAt: new Date().toISOString(), repo: slug };
if (slug) {
  signal.github = pick(gh(`repos/${slug}`), ['stargazers_count', 'forks_count', 'subscribers_count', 'open_issues_count', 'created_at', 'pushed_at']);
  const issues = gh(`repos/${slug}/issues?state=all&per_page=100`);
  // The issues endpoint lists pull requests too.
  signal.issues = issues.unavailable ? issues : issues.map((i) => ({ number: i.number, kind: i.pull_request ? 'pull request' : 'issue', state: i.state, author: i.user?.login, title: i.title, url: i.html_url }));
  // Traffic keeps 14 days and needs push access, so a machine without the owner's login reports it as unavailable.
  signal.views = pick(gh(`repos/${slug}/traffic/views`), ['count', 'uniques']);
  signal.clones = { ...pick(gh(`repos/${slug}/traffic/clones`), ['count', 'uniques']), caveat: 'Includes the fleet: nightly mirrors, our own clones, scanners.' };
  signal.referrers = gh(`repos/${slug}/traffic/popular/referrers`);
}
const DAY = 86_400_000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const range = await npm(`https://api.npmjs.org/downloads/range/${iso(Date.now() - 30 * DAY)}:${iso(Date.now())}/${pkg.name}`);
signal.npm = range.unavailable ? range : { daily: range.downloads.filter((d) => d.downloads), caveat: 'Counts tarball fetches. A publish draws mirrors and scanners for 2 to 3 days; read the later days as the floor.' };
signal.rivals = {};
for (const name of RIVALS) {
  const [meta, week] = await Promise.all([npm(`https://registry.npmjs.org/${name}/latest`), npm(`https://api.npmjs.org/downloads/point/last-week/${name}`)]);
  signal.rivals[name] = meta.unavailable ? meta : { version: meta.version, description: meta.description, lastWeek: week.unavailable ? week : week.downloads };
}

// ---------- Cards and video ----------
const downloads = ls(join(homedir(), 'Downloads'));
const cardsDir = v.cards ? resolve(v.cards) : newest(downloads.filter((p) => /cod(e|ing)-wrap(ped)?-\d{4}-cards/.test(basename(p)) && statSync(p).isDirectory()));
const fixtures = join(REPO, 'test/page/cards.spec.ts-snapshots');
const source = cardsDir ? 'a real export from this machine' : 'committed test snapshots (made-up data)';
const cards = ls(cardsDir ?? fixtures).filter((p) => p.endsWith('.png')).sort();
const visuals = { source, folder: cardsDir ?? fixtures, exportedAt: cardsDir ? statSync(cards[0] ?? cardsDir).mtime.toISOString() : null, cards };
visuals.repoLastCommit = (() => { try { return run('git', ['-C', REPO, 'log', '-1', '--format=%cI %h %s']).trim(); } catch (e) { return unavailable(e.message); } })();
if (has('ffmpeg') && cards.length) {
  visuals.sheets = [];
  for (let i = 0; i < cards.length; i += 4) {
    const set = cards.slice(i, i + 4);
    const out = join(OUT, `sheet-${i / 4 + 1}.png`);
    const scaled = set.map((_, k) => `[${k}:v]scale=540:960[s${k}]`).join(';');
    const graph = set.length === 1 ? '[0:v]scale=540:960' : `${scaled};${set.map((_, k) => `[s${k}]`).join('')}hstack=inputs=${set.length}`;
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...set.flatMap((p) => ['-i', p]), '-filter_complex', graph, '-frames:v', '1', out]);
    if (r.status === 0) visuals.sheets.push(out);
  }
}
const video = newest(downloads.filter((p) => /cod(e|ing)-wrap.*\.(mp4|webm)$/.test(basename(p))));
if (video && has('ffprobe')) {
  try {
    const p = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', video]));
    visuals.video = { file: video, seconds: Number(p.format.duration), hasAudio: p.streams.some((s) => s.codec_type === 'audio') };
  } catch (e) { visuals.video = unavailable(e.message); }
} else visuals.video = unavailable(video ? 'no ffprobe' : 'no exported video in Downloads');

// ---------- The report behind the cards, without icons ----------
const homes = ['.code-wrap', '.coding-wrapped'].map((d) => join(homedir(), d));
const dataFiles = homes.flatMap((h) => [...ls(h), ...ls(h).flatMap(ls)]);
// A split report is never picked up by itself: a work report must not land in a personal review.
const reportFile = v.report ? resolve(v.report) : newest(dataFiles.filter((p) => /^wrapped-\d{4}\.json$/.test(basename(p))));
let report = unavailable('no wrapped-<year>.json on this machine');
if (reportFile) {
  const r = JSON.parse(readFileSync(reportFile, 'utf8'));
  report = { file: reportFile, year: r.year, scope: r.scope, through: r.through, sources: r.sources, cards: r.cards };
}

// ---------- Archetypes: made-up builders, plus this machine's real year when its events are here ----------
let archetypes = unavailable('dist is not built: npm install && npm run build');
const built = join(REPO, 'dist/crunch/archetypes.js');
if (existsSync(built)) {
  const { ARCHETYPES, pickArchetype } = await import(pathToFileURL(built).href);
  const P = (...hours) => hours.map((h, i) => ({ project: { id: `p${i}`, name: `p${i}`, tag: 'personal' }, hours: h }));
  const base = { year: 2026, activeDays: 150, nightShare: 0.1, weekendShare: 0.1, tagsPerActiveMonth: 0, streak: { days: 9 }, agentHours: { claude: 300 },
    projects: P(90, 80, 70, 60), weeklyHours: Array.from({ length: 50 }, (_, i) => (i % 2 ? 10 : 2)) };
  const builders = {
    'works evenly, all 24 hours and all 7 days (no habit at all)': { nightShare: 7 / 24, weekendShare: 2 / 7 },
    'office hours, weekdays only, 2 projects': { nightShare: 0.02, weekendShare: 0.02, projects: P(200, 120) },
    'one evening hobby project': { nightShare: 0.3, weekendShare: 0.35, projects: P(120), activeDays: 60 },
    'library author, 2 releases a month': { tagsPerActiveMonth: 2 },
    'library author, 4 releases a month': { tagsPerActiveMonth: 4 },
    'releases 90 a month and runs 14 projects': { tagsPerActiveMonth: 90, projects: P(...Array(14).fill(40)) },
    'two agents, split 50/50': { agentHours: { claude: 150, codex: 150 } },
    'one agent at 98 percent, three others tried': { agentHours: { claude: 1851, codex: 19, gemini: 11, antigravity: 2 } },
    '100-day streak in a 250-day year': { streak: { days: 100 }, activeDays: 250 },
    '14 active days, all in a row, nothing else': { streak: { days: 14 }, activeDays: 14, projects: P(20) },
    'git only, no agent logs': { agentHours: {}, projects: [], weeklyHours: [], nightShare: 0, weekendShare: 0, streak: null },
  };
  archetypes = { madeUpBuilders: Object.entries(builders).map(([who, over]) => {
    const m = { ...base, ...over };
    const got = pickArchetype(m);
    return { who, picked: got?.name ?? null, reason: got?.reason ?? null, scores: Object.fromEntries(ARCHETYPES.map((a) => [a.name, Math.round(a.score(m) * 1000) / 1000])) };
  }) };
  const events = v.events ? resolve(v.events) : newest(dataFiles.filter((p) => /^events-.*\.json$/.test(basename(p))));
  if (events) {
    const tmp = join(tmpdir(), `review-board-${process.pid}.json`);
    try {
      const txt = run(process.execPath, ['--max-old-space-size=8192', join(REPO, 'dist/cli.js'), 'crunch', events, '--debug-archetypes', '--no-icons', '--out', tmp]);
      archetypes.thisYear = Object.fromEntries([...txt.matchAll(/^(\S.*?)\s{2,}(\d\.\d{3})$/gm)].map((m) => [m[1], Number(m[2])]));
    } catch (e) { archetypes.thisYear = unavailable(e.message); }
  } else archetypes.thisYear = unavailable('no events file on this machine');
}

const save = (name, data) => writeFileSync(join(OUT, name), JSON.stringify(data, null, 2));
save('signal.json', signal);
save('visuals.json', visuals);
save('report.json', report);
save('archetypes.json', archetypes);
const missing = Object.entries({ github: signal.github, issues: signal.issues, views: signal.views, npm: signal.npm, report, archetypes, video: visuals.video })
  .filter(([, x]) => x?.unavailable).map(([k, x]) => `${k}: ${x.unavailable}`);
console.log([`Evidence for ${pkg.name}@${pkg.version} on ${hostname()}: ${OUT}`, `Cards: ${cards.length} from ${source}.`,
  missing.length ? `Not available here:\n  ${missing.join('\n  ')}` : 'Every source was read.'].join('\n'));
