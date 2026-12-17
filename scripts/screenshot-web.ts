/**
 * Visual check for the web client: drives the real UI in headless Chrome at a phone viewport
 * and writes PNGs to /downloads.
 *
 * Every shot is a viewport shot, never full-page: Chrome paints sticky and fixed bars at the
 * bottom of a full-page capture, which makes a correct layout look broken. A phone user sees
 * a viewport, so that is what gets captured, at the top and at the bottom of each page.
 *
 * Strings only are passed to the page: the tsx loader's helpers (__name) do not exist in the
 * page context.
 */
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.WEB_URL ?? 'http://localhost:5173';
const OUT = process.env.OUT_DIR ?? '/downloads';

const shot = async (page: import('puppeteer-core').Page, name: string) => {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  process.stdout.write(`captured ${name}\n`);
};

const scrollToBottom = async (page: import('puppeteer-core').Page) => {
  await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
  await new Promise((resolve) => setTimeout(resolve, 500));
};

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
  await shot(page, 'orderflow-01-login');

  await page.type('input[name="email"]', 'owner@northwind.demo');
  await page.type('input[name="password"]', 'Str0ngPassword!23');
  await page.keyboard.press('Enter');
  await page.waitForFunction('document.body.innerText.includes("Today")', { timeout: 25000 });
  await new Promise((resolve) => setTimeout(resolve, 800));

  const pages: { name: string; path: string; ready: string }[] = [
    { name: '02-dashboard', path: '/', ready: 'document.body.innerText.includes("Orders by state")' },
    { name: '03-orders', path: '/orders', ready: 'document.querySelector(\'a[href^="/orders/"]\') !== null' },
    { name: '05-stock', path: '/stock', ready: 'document.body.innerText.includes("Stock")' },
    { name: '06-products', path: '/products', ready: 'document.body.innerText.includes("Products")' },
  ];

  for (const target of pages) {
    await page.goto(`${BASE}${target.path}`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(target.ready, { timeout: 25000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await shot(page, `orderflow-${target.name}-top`);
    await scrollToBottom(page);
    await shot(page, `orderflow-${target.name}-bottom`);
  }

  await page.goto(`${BASE}/orders`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('document.querySelector(\'a[href^="/orders/"]\') !== null', { timeout: 25000 });
  const href = (await page.evaluate('document.querySelector(\'a[href^="/orders/"]\').getAttribute("href")')) as string;
  await page.goto(`${BASE}${href}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('document.body.innerText.includes("Items")', { timeout: 25000 });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await shot(page, 'orderflow-04-order-detail-top');
  await scrollToBottom(page);
  await shot(page, 'orderflow-04-order-detail-bottom');

  await browser.close();
  process.stdout.write('screenshots written\n');
}

main().catch((error) => {
  process.stderr.write(`screenshot run failed: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
