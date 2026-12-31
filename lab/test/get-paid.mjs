/* /get with a payment that has not bought its certificate yet, at 375 and 1360 px, with a made-up client: no node, no network, no
   server (the files are answered from this repo).  Run: node lab/test/get-paid.mjs [folder for screenshots] */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire('/Users/artem/Desktop/sol/_solkit/onair/')('playwright-core');
const root = path.resolve(import.meta.dirname, '../..'), shots = process.argv[2], TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const SIG = '5'.repeat(44) + '7'.repeat(44), W = 'So11111111111111111111111111111111111111112';
const client = `export { explain } from '/client/errors.js';
const K = 'pof:paid:v1:demo'; let mode = 'low'; window.setMode = m => { mode = m; }; window.asked = [];
export async function createPofClient() { return { onStatus() {}, connect: async () => {}, wallet: () => ({ address: '${W}', wallet: 'Demo' }), ready: async () => {}, deriveVault: async () => ({ owner: '${W}', registered: true, mode: 'signature' }), notes: async () => [], balance: () => 0n,
  choose: async () => null, privacy: async () => ({ ok: true, warnings: [] }), waitForAge: async () => {}, credits: { count: async () => 0, fingerprint: async () => '', offer: async () => ({ bundles: [5] }) }, kits: { list: async () => [] },
  paid: { get: async () => { const r = localStorage.getItem(K); return r && JSON.parse(r); }, forget: async () => localStorage.removeItem(K) },
  certify: async q => { window.asked.push(q); throw Object.assign(Error('x'), mode === 'low' ? { code: 'RELAY_LOW', paid: true } : { code: 'CHAIN_UNCERTAIN', paid: true }); } }; }`;
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
try {
  for (const width of [375, 1360]) {
    const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 812 : 900 }, deviceScaleFactor: 2, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) }), page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await ctx.route('**/*', r => {
      const u = new URL(r.request().url()); if (u.hostname !== 'localhost') return r.abort();
      if (u.pathname === '/client/pof-client.js') return r.fulfill({ contentType: 'text/javascript', body: client });
      if (u.pathname === '/client/wallet.js') return r.fulfill({ contentType: 'text/javascript', body: 'export {}' });
      if (u.pathname.startsWith('/api/')) return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"OFF","message":"off"}}' });
      const f = path.join(root, u.pathname === '/get' ? 'get.html' : u.pathname); if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return r.fulfill({ status: 404, body: '' });
      let body = fs.readFileSync(f); if (u.pathname === '/config.js') body = body + '\n;window.POF = { ...(window.POF || {}), LIVE: true };';
      return r.fulfill({ contentType: TYPES[path.extname(f)] || 'application/octet-stream', body });
    });
    const shot = async (name, sel) => { if (shots) { await page.locator(sel).scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `${name}-${width}.png`) }); } };
    const seen = sel => page.locator(sel).isVisible();
    await page.goto('http://localhost/get'); await page.waitForTimeout(300); assert.equal(await seen('[data-paid-here]'), false); assert.equal(await seen('[data-paid]'), false);
    await page.evaluate(sig => localStorage.setItem('pof:paid:v1:demo', JSON.stringify({ request: { kind: 2, value: null, asset: 0, tier: 1 }, lamports: '13052817', payment: sig })), SIG);
    await page.reload(); await page.waitForSelector('[data-paid-here]:visible'); await shot('arrive', '[data-paid-here]');
    await page.click('[data-act="connect"]'); await page.waitForSelector('[data-act="vault"]:not([disabled])'); await page.click('[data-act="vault"]'); await page.waitForSelector('[data-paid]:visible');
    assert.equal(await seen('[data-paid-here]'), false); assert.match(await page.textContent('[data-paid]'), /You already paid\. Continue\..*0\.013 SOL for a badge, .*Nothing is paid again/s);
    assert.equal(await seen('[data-act="certify"]'), true, 'a wallet certificate is chosen: it is not the paid one'); assert.equal(await seen('[data-paid-other]'), false); await shot('paid', '[data-paid]');
    await page.click('[data-act="continue"]'); await page.waitForSelector('[data-error]:visible');
    assert.deepEqual(await page.evaluate(() => window.asked.map(q => [q.subjectKind, q.asset, q.tier, q.payNow])), [[2, 0, 1, false]]);
    assert.match(await page.textContent('[data-error]'), /low on SOL.*You already paid\. Continue when you are ready: nothing is paid again/s); assert.equal(await seen('[data-paid]'), true); assert.equal(await seen('[data-act="certify"]'), false, 'one way on'); await shot('refused', '[data-error]');
    await page.evaluate(() => { const t = document.querySelector('input[name="tier"][value="2"]'); t.disabled = false; t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForSelector('[data-paid-other]:visible'); assert.equal(await seen('[data-act="certify"]'), true); await shot('other', '[data-paid]');
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${wide} px too wide`);
    page.once('dialog', d => { assert.match(d.message(), /not returned/); d.accept(); }); await page.click('[data-act="forget"]'); await page.waitForSelector('[data-paid]', { state: 'hidden' });
    assert.deepEqual(errors, []); console.log(`ok   ${width} px`); await ctx.close();
    const bare = await browser.newContext({ viewport: { width, height: 800 } }), p2 = await bare.newPage(); await bare.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } })); // storage blocked
    await bare.route('**/*', r => { const u = new URL(r.request().url()), f = path.join(root, u.pathname === '/get' ? 'get.html' : u.pathname); return u.hostname === 'localhost' && !u.pathname.startsWith('/api/') && fs.existsSync(f) && !fs.statSync(f).isDirectory() ? r.fulfill({ contentType: TYPES[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) }) : r.abort(); });
    const e2 = []; p2.on('pageerror', e => e2.push(String(e))); await p2.goto('http://localhost/get'); await p2.waitForTimeout(500); assert.deepEqual(e2, []);
    const real = await p2.evaluate(async () => { const m = await import('/client/pof-client.js'); const c = await m.createPofClient({ network: 'mainnet' }); return c.remembers; }); assert.equal(real, false); console.log(`ok   ${width} px, storage blocked: the page and the real client open, and it knows it cannot remember`); await bare.close();
  }
} finally { await browser.close(); }
