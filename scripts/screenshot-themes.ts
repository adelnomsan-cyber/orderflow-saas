/**
 * Screenshots of the interface in both themes and both languages, at phone size.
 *
 * Each combination is applied the way a person applies it: the preference is written where the
 * app reads it before the first paint, then the app is driven normally. If the theme or the
 * direction were only half-wired, these shots would show it.
 *
 *   OUT_DIR=/tmp/shots npx tsx scripts/screenshot-themes.ts
 */
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.WEB_URL ?? 'http://localhost:10000';
const OUT = process.env.OUT_DIR ?? '/tmp/theme-shots';
const COMBOS = [
  { name: 'light-en', theme: 'light', language: 'en' },
  { name: 'dark-en', theme: 'dark', language: 'en' },
  { name: 'light-ar', theme: 'light', language: 'ar' },
  { name: 'dark-ar', theme: 'dark', language: 'ar' },
];
const PAGES: { name: string; path?: string; pick?: string; ready: string }[] = [
  { name: 'dashboard', path: '/', ready: 'document.body.innerText.length > 40' },
  { name: 'orders', path: '/orders', ready: 'document.querySelector(\'a[href^="/orders/"]\') !== null' },
  { name: 'settings', path: '/settings', ready: 'document.body.innerText.includes("English")' },
  { name: 'analytics', path: '/analytics', ready: 'document.querySelector(\'[role="img"]\') !== null' },
  { name: 'discounts', path: '/discounts', ready: 'document.querySelector(\'[data-testid="discount-code"]\') !== null' },
  {
    // Walk the order list until a receipt with a discount line turns up: the demo seed gives one
    // order a code, and the list is newest first, so the position is not fixed.
    name: 'order-discount',
    path: '/orders',
    pick: 'document.querySelector(\'[data-testid="discount-line"]\') !== null',
    ready: 'document.querySelector(\'[data-testid="discount-line"]\') !== null',
  },
];

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome-stable',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });

  for (const combo of COMBOS) {
    // A fresh context per combination: its own cookies and storage, so each one signs in cleanly
    // and nothing from the previous theme can leak into the next.
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    // Written before any script runs, exactly where the app looks for it.
    await page.evaluateOnNewDocument(
      `localStorage.setItem('orderflow.preferences', JSON.stringify({ theme: '${combo.theme}', language: '${combo.language}' }));`,
    );
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' });
    await page.type('input[name="email"]', 'owner@northwind.demo');
    await page.type('input[name="password"]', 'Str0ngPassword!23');
    await page.keyboard.press('Enter');
    await page.waitForFunction('!document.querySelector(\'input[name="email"]\')', { timeout: 30000 });
    await new Promise((resolve) => setTimeout(resolve, 900));

    const applied = await page.evaluate('({ theme: document.documentElement.dataset.theme, dir: document.documentElement.dir, lang: document.documentElement.lang })');
    process.stdout.write(`${combo.name}: theme=${(applied as { theme: string }).theme} dir=${(applied as { dir: string }).dir} lang=${(applied as { lang: string }).lang}\n`);

    for (const target of PAGES) {
      await page.goto(`${BASE}${target.path}`, { waitUntil: 'networkidle0' });
      if (target.pick) {
        const hrefs = (await page.evaluate(
          '[...document.querySelectorAll(\'a[href^="/orders/"]\')].map((a) => a.getAttribute("href"))',
        )) as (string | null)[];
        let found = false;
        for (const href of hrefs) {
          if (!href) continue;
          await page.goto(`${BASE}${href}`, { waitUntil: 'networkidle0' });
          if (await page.evaluate(target.pick)) {
            found = true;
            break;
          }
        }
        if (!found) throw new Error(`${target.name}: no order showed a discount line`);
      }
      await page.waitForFunction(target.ready, { timeout: 30000 });
      await new Promise((resolve) => setTimeout(resolve, 600));
      await page.screenshot({ path: `${OUT}/${combo.name}-${target.name}.png` });
      process.stdout.write(`captured ${combo.name}-${target.name}\n`);
    }
    await page.close();
    await context.close();
  }

  await browser.close();
  process.stdout.write('theme screenshots written\n');
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
