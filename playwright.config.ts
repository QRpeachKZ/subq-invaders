import { defineConfig } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Chromium binary resolution.
// Playwright's pinned revision may not be installed locally (or on CI images
// that ship a different browser build). If the default binary for the pinned
// revision is missing, fall back to the newest chromium-* build present under
// ~/.cache/ms-playwright so `npm run test:e2e` works out of the box.
// ---------------------------------------------------------------------------

function playwrightCacheDir(): string {
  return join(homedir(), '.cache', 'ms-playwright');
}

function pinnedChromiumRevision(): number | null {
  try {
    const browsersJson = JSON.parse(
      readFileSync(join(__dirname, 'node_modules', 'playwright-core', 'browsers.json'), 'utf8')
    ) as { browsers?: { name: string; revision: number }[] };
    const chromium = browsersJson.browsers?.find((b) => b.name === 'chromium');
    return chromium ? chromium.revision : null;
  } catch {
    return null;
  }
}

function chromiumBinaryExists(revision: number): boolean {
  const dir = playwrightCacheDir();
  return (
    existsSync(join(dir, `chromium-${revision}`, 'chrome-linux64', 'chrome')) ||
    existsSync(join(dir, `chromium-${revision}`, 'chrome-linux', 'chrome'))
  );
}

function detectInstalledChromium(): string | undefined {
  const dir = playwrightCacheDir();
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return undefined;
  }
  const revisions = entries
    .map((name) => /^chromium-(\d+)$/.exec(name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => parseInt(m[1], 10))
    .sort((a, b) => b - a);
  for (const rev of revisions) {
    for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const candidate = join(dir, `chromium-${rev}`, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function resolveChromiumExecutable(): string | undefined {
  const pinned = pinnedChromiumRevision();
  if (pinned !== null && chromiumBinaryExists(pinned)) return undefined; // default works
  return detectInstalledChromium();
}

// Minimal Linux hosts (containers/CI) often lack the X/ATK shared libraries
// Chromium needs. When a pre-staged chrome-libs directory exists, point the
// browser process at it via LD_LIBRARY_PATH.
function detectChromeLibsDir(): string | undefined {
  const candidates = [
    join(homedir(), '.local', 'chrome-libs', 'usr', 'lib', 'x86_64-linux-gnu'),
    join(homedir(), '.local', 'chrome-libs', 'usr', 'lib64'),
    '/tmp/chromium-deps/root/usr/lib/x86_64-linux-gnu',
    '/tmp/chromium-libs/root/usr/lib/x86_64-linux-gnu'
  ];
  return candidates.find((dir) => existsSync(dir));
}

const chromiumExecutable = resolveChromiumExecutable();
const chromeLibsDir = detectChromeLibsDir();

const browserEnv = chromeLibsDir
  ? {
      ...Object.fromEntries(
        Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)
      ),
      LD_LIBRARY_PATH: `${chromeLibsDir}:${process.env.LD_LIBRARY_PATH ?? ''}`
    }
  : undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1280, height: 800 },
    trace: 'on-first-retry',
    ...(chromiumExecutable || browserEnv
      ? {
          launchOptions: {
            ...(chromiumExecutable ? { executablePath: chromiumExecutable } : {}),
            ...(browserEnv ? { env: browserEnv } : {})
          }
        }
      : {})
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: { browserName: 'chromium' }
    }
  ],
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: true,
    timeout: 30000
  }
});
