import puppeteer from 'puppeteer-core';

const BASE = 'http://localhost:5173';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome-stable', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' });
await page.type('input[name="email"]', 'owner@northwind.demo');
await page.type('input[name="password"]', 'Str0ngPassword!23');
await page.keyboard.press('Enter');
await page.waitForFunction('document.body.innerText.includes("Today")', { timeout: 20000 });
await page.goto(`${BASE}/orders`, { waitUntil: 'networkidle0' });
await page.waitForFunction('document.querySelector(\'a[href^="/orders/"]\') !== null', { timeout: 20000 });
const href = (await page.evaluate('document.querySelector(\'a[href^="/orders/"]\')?.getAttribute("href") ?? ""')) as string;
await page.goto(`${BASE}${href}`, { waitUntil: 'networkidle0' });
await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
await new Promise((r) => setTimeout(r, 500));
const report = (await page.evaluate(`(() => {
  const nav = document.querySelector('nav');
  const buttons = [...document.querySelectorAll('button')].map((b) => ({ text: b.textContent, rect: b.getBoundingClientRect() }));
  const navRect = nav.getBoundingClientRect();
  const refund = buttons.find((b) => (b.text || '').includes('Refund'));
  return JSON.stringify({
    navTop: Math.round(navRect.top),
    refundBottom: refund ? Math.round(refund.rect.bottom) : null,
    overlaps: refund ? refund.rect.bottom > navRect.top : null,
    viewport: window.innerHeight,
  });
})()`)) as string;
process.stdout.write(`layout ${report}\n`);
await page.screenshot({ path: '/downloads/orderflow-06-order-detail-bottom.png' });
await browser.close();
