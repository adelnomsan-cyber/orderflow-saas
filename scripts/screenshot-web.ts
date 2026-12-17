/**
 * Visual check for the web client: drives the real UI in headless Chrome at a phone viewport
 * and writes PNGs to /downloads. Fails loudly if an expected element never appears.
 *
 *   npx tsx scripts/screenshot-web.ts
 */
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.WEB_URL ?? 'http://localhost:5173';
const OUT = process.env.OUT_DIR ?? '/downloads';

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome-stable',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' });
  await page.screenshot({ path: `${OUT}/orderflow-01-login.png` });
  process.stdout.write('captured login\n');

  await page.type('input[name="email"]', 'owner@northwind.demo');
  await page.type('input[name="password"]', 'Str0ngPassword!23');
  // Strings only: puppeteer evaluates functions in the page, and the tsx loader's helper
  // (__name) does not exist there.
  await page.keyboard.press('Enter');
  await page.waitForFunction('document.body.innerText.includes("Today")', { timeout: 20000 });
  await new Promise((resolve) => setTimeout(resolve, 800));
  await page.screenshot({ path: `${OUT}/orderflow-02-dashboard.png`, fullPage: true });
  process.stdout.write('captured dashboard\n');

  await page.goto(`${BASE}/orders`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('document.body.innerText.length > 200', { timeout: 15000 });
  await page.screenshot({ path: `${OUT}/orderflow-03-orders.png`, fullPage: true });
  process.stdout.write('captured orders\n');

  const href = (await page.evaluate('document.querySelector(\'a[href^="/orders/"]\')?.getAttribute("href") ?? ""')) as string;
  if (href) {
    await page.goto(`${BASE}${href}`, { waitUntil: 'networkidle0' });
    await page.waitForFunction('document.body.innerText.includes("Items")', { timeout: 20000 });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await page.screenshot({ path: `${OUT}/orderflow-04-order-detail.png`, fullPage: true });
    process.stdout.write('captured order detail\n');
  }

  await page.goto(`${BASE}/stock`, { waitUntil: 'networkidle0' });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.screenshot({ path: `${OUT}/orderflow-05-stock.png`, fullPage: true });
  process.stdout.write('captured stock\n');

  await browser.close();
  process.stdout.write('screenshots written\n');
}

main().catch((error) => {
  process.stderr.write(`screenshot run failed: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
