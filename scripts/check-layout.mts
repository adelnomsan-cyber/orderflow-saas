/**
 * Layout proof for the bottom tab bar: for every page, scroll to the document bottom and
 * measure the gap between the lowest control and the top of the tab bar. Zero overlap is the
 * assertion; the numbers are printed so a human can check them.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.WEB_URL ?? 'http://localhost:5173';
const OUT = process.env.OUT_DIR ?? '/downloads';

const PAGES = [
  { name: 'dashboard', path: '/' },
  { name: 'orders', path: '/orders' },
  { name: 'products', path: '/products' },
  { name: 'stock', path: '/stock' },
  { name: 'order-detail', path: '' },
];

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' });
await page.type('input[name="email"]', 'owner@northwind.demo');
await page.type('input[name="password"]', 'Str0ngPassword!23');
await page.keyboard.press('Enter');
await page.waitForFunction('document.body.innerText.includes("Today")', { timeout: 20000 });

await page.goto(`${BASE}/orders`, { waitUntil: 'networkidle0' });
await page.waitForFunction('document.querySelector(\'a[href^="/orders/"]\') !== null', { timeout: 20000 });
const firstOrder = (await page.evaluate('document.querySelector(\'a[href^="/orders/"]\').getAttribute("href")')) as string;

let failures = 0;
for (const target of PAGES) {
  const path = target.name === 'order-detail' ? firstOrder : target.path;
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('document.querySelector(\'[data-testid="tab-bar"]\') !== null', { timeout: 20000 });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
  await new Promise((resolve) => setTimeout(resolve, 400));

  const result = (await page.evaluate(`(() => {
    const bar = document.querySelector('[data-testid="tab-bar"]').getBoundingClientRect();
    const controls = [...document.querySelectorAll('main button, main a, main input, main select, main [data-testid]')]
      .map((el) => ({ text: (el.textContent || el.getAttribute('name') || el.tagName).trim().slice(0, 24), rect: el.getBoundingClientRect() }))
      .filter((item) => item.rect.height > 0 && item.rect.bottom > 0);
    const lowest = controls.sort((a, b) => b.rect.bottom - a.rect.bottom)[0];
    return JSON.stringify({
      barTop: Math.round(bar.top),
      lowestBottom: lowest ? Math.round(lowest.rect.bottom) : null,
      lowestLabel: lowest ? lowest.text : null,
      overlapPx: lowest ? Math.max(0, Math.round(lowest.rect.bottom - bar.top)) : 0,
      docHeight: Math.round(document.documentElement.scrollHeight),
      viewport: window.innerHeight,
    });
  })()`)) as string;
  const parsed = JSON.parse(result) as { overlapPx: number };
  if (parsed.overlapPx > 0) failures += 1;
  process.stdout.write(`${target.name.padEnd(13)} ${result}\n`);
  await page.screenshot({ path: `${OUT}/orderflow-bottom-${target.name}.png` });
}

await browser.close();
process.stdout.write(failures === 0 ? 'LAYOUT OK: no control overlaps the tab bar\n' : `LAYOUT FAILED: ${failures} page(s) overlap\n`);
process.exit(failures === 0 ? 0 : 1);
