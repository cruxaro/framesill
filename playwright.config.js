import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const port = '8182';
const baseURL = 'http://127.0.0.1:' + port;
export default defineConfig({
  testDir: './browser',
  workers: 1,
  timeout: 60_000,
  use: { baseURL, channel: 'chrome', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: {
    command: 'node server.js',
    url: baseURL,
    env: { FRAMESILL_PORT: port, FRAMESILL_WORKSPACE: process.env.FRAMESILL_BROWSER_WORKSPACE ??
      mkdtempSync(join(tmpdir(), 'framesill-browser-')) },
  },
});
