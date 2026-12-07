import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The crunch step reads ~/.coding-wrapped (config, names map). Point it at an empty temp home so the
// snapshots depend on the invented fixture alone, never on this machine's real files.
const home = join(tmpdir(), 'coding-wrapped-pw-home');

export default defineConfig({
  testDir: 'test/page',
  use: { baseURL: 'http://127.0.0.1:4789', viewport: { width: 1200, height: 2000 }, browserName: 'chromium' },
  webServer: {
    command: 'npm run build && npx tsx src/cli.ts crunch test/fixtures/report/events-2026.json --tz UTC --out test/fixtures/report/wrapped-2026.json && node dist/cli.js open test/fixtures/report/wrapped-2026.json --port 4789 --no-browser',
    url: 'http://127.0.0.1:4789', reuseExistingServer: false, timeout: 120_000,
    // Blank ElevenLabs vars: the e2e render is silent, and no key on this machine can reach a test.
    env: { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'local'), ELEVENLABS_API_KEY: '', ELEVENLABS_VOICE_ID: '' },
  },
});
