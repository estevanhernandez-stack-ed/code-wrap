import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

/** A solid 1080x1920 PNG made by ffmpeg, so no binary fixture is committed. */
export const card = (dir: string, name = 'c.png', color = '0x223344'): Buffer => {
  const f = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=1080x1920`, '-frames:v', '1', f]);
  return readFileSync(f);
};

/** A silent mp3 of the given length, standing in for a narration file. */
export const silentMp3 = (dir: string, seconds: number, name = 'a.mp3'): Buffer => {
  const f = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(seconds), '-c:a', 'libmp3lame', f]);
  return readFileSync(f);
};

export const probe = (file: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
  'stream=codec_type,width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' })) as
  { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
