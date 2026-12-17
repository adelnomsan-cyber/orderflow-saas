/**
 * Proves the direction that was broken: a change made to the account elsewhere reaches a browser
 * whose cache disagrees.
 *
 *   1. the browser caches dark/Arabic and signs in
 *   2. the account is then set to light/English through the API, as another session would
 *   3. the page reloads with the cache still saying dark/Arabic
 *   4. the interface must end on light/English, and the cache must be rewritten to match
 *
 *   WEB_URL=http://localhost:10000 npx tsx scripts/check-prefs-sync.ts
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.WEB_URL ?? 'http://localhost:10000';
const EMAIL = 'owner@northwind.demo';
const PASSWORD = 'Str0ngPassword!23';

const api = async <T>(path: string, init: RequestInit = {}, token?: string): Promise<T> => {
  const response = await fetch(`${BASE}/api/v1${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};

async function main(): Promise<void> {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome-stable',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  // The browser's cached choice, written before anything runs.
  await page.evaluateOnNewDocument(
    "localStorage.setItem('orderflow.preferences', JSON.stringify({ theme: 'dark', language: 'ar' }));",
  );
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' });
  await page.type('input[name="email"]', EMAIL);
  await page.type('input[name="password"]', PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForFunction('!document.querySelector(\'input[name="email"]\')', { timeout: 30000 });
  const first = await page.evaluate('({ theme: document.documentElement.dataset.theme, lang: document.documentElement.lang })');
  process.stdout.write(`signed in with a dark/Arabic cache: ${JSON.stringify(first)}\n`);

  // Another session changes the account's choice.
  const login = await api<{ accessToken: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  await api('/auth/preferences', { method: 'PATCH', body: JSON.stringify({ theme: 'light', language: 'en' }) }, login.accessToken);
  process.stdout.write('account preference set to light/English through the API\n');

  // Reload with the cache still saying dark/Arabic.
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction('!document.querySelector(\'input[name="email"]\')', { timeout: 30000 });
  await page.waitForFunction('document.documentElement.dataset.theme === "light"', { timeout: 15000 }).catch(() => undefined);
  const after = await page.evaluate(
    '({ theme: document.documentElement.dataset.theme, lang: document.documentElement.lang, dir: document.documentElement.dir, cache: localStorage.getItem("orderflow.preferences") })',
  ) as { theme: string; lang: string; dir: string; cache: string };
  process.stdout.write(`after reload: ${JSON.stringify(after)}\n`);

  const passed = after.theme === 'light' && after.lang === 'en' && after.dir === 'ltr' && after.cache.includes('"light"');
  await page.screenshot({ path: '/tmp/prefs-sync-after.png' });
  await page.close();
  await context.close();
  await browser.close();
  if (!passed) {
    process.stderr.write('PREFERENCES SYNC FAILED: the interface did not follow the account\n');
    process.exit(1);
  }
  process.stdout.write('PREFERENCES SYNC PASSED: the account wins and the cache was rewritten\n');
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
