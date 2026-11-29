// End-to-end browser test: boots the real server (serving client/dist) and drives it with Chrome.
// Run:  node tools/offline-build.mjs && node tools/e2e.mjs      (needs playwright + a Chrome binary)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
const require = createRequire(path.join(globalRoot, 'x.js'));
const { chromium } = require('playwright');
const { createApp } = await import(path.join(root, '..', 'server', 'src', 'app.js'));

const shots = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'sv-shots');
fs.mkdirSync(shots, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-e2e-'));
const app = createApp({ DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1', RUN_JOBS: 'false', RATE_LIMIT_SCALE: '1000', CLIENT_DIST: path.join(root, 'dist') });
const addr = await app.listen();
const BASE = `http://127.0.0.1:${addr.port}`;

// Real files to upload
const pdfPath = path.join(dataDir, 'Aadhaar Card.pdf');
fs.writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const pngPath = path.join(dataDir, 'PAN scan.png');
const sharp = require('sharp');
await sharp({ create: { width: 320, height: 200, channels: 3, background: '#0d9488' } }).png().toFile(pngPath);
const badPath = path.join(dataDir, 'notes.txt');
fs.writeFileSync(badPath, 'not allowed');

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1, userAgent: undefined });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

let step = 0;
const ok = (msg) => console.log(`  ✓ ${++step}. ${msg}`);
const shot = (name) => page.screenshot({ path: path.join(shots, `${String(step).padStart(2, '0')}-${name}.png`) });
const lastCode = (email) => /Your code: (\d{6})/.exec([...app.mailer.outbox].reverse().find((m) => m.to === email).text)[1];
const toast = (text) => page.locator('.toast', { hasText: text }).first().waitFor();

const EMAIL = 'asha@example.com';
const PW = 'Str0ngPassw0rd!';
let shareUrl = '';

try {
  console.log('Browser end-to-end test');

  // ---------- register + verify
  await page.goto(BASE);
  await page.waitForURL('**/login');
  ok('unauthenticated visitor is sent to /login');
  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByLabel('Full name').fill('Asha Verma');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PW);
  await shot('register');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/verify**');
  await page.getByLabel('Verification code').fill('000000');
  await page.getByRole('button', { name: 'Verify email' }).click();
  await page.getByRole('alert').waitFor();
  ok('wrong verification code is rejected with an inline error');
  await page.getByLabel('Verification code').fill(lastCode(EMAIL));
  await page.getByRole('button', { name: 'Verify email' }).click();
  await page.waitForURL('**/login');
  ok('email verified with the code from the mailbox');

  // ---------- login
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill('WrongPassword1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('alert').filter({ hasText: 'Invalid email or password' }).waitFor();
  ok('wrong password shows a generic error');
  await page.getByLabel('Password').fill(PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: /Asha/ }).waitFor();
  await shot('dashboard-empty');
  ok('signed in, dashboard greets the user');

  // ---------- session survives a reload (httpOnly refresh cookie)
  await page.reload();
  await page.getByRole('heading', { name: /Asha/ }).waitFor();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + document.cookie);
  assert.ok(!/eyJ|sv_rt/.test(stored), 'no token may be readable by page scripts');
  ok('session survives reload; no token is readable from JS storage or document.cookie');

  // ---------- upload
  await page.getByRole('link', { name: 'My vault' }).click();
  await page.getByRole('heading', { name: 'All documents' }).waitFor();
  await page.getByTestId('file-input').setInputFiles([pdfPath, pngPath, badPath]);
  await page.getByText('Only PDF, JPG and PNG files are allowed').waitFor();
  await page.locator('.doc-title', { hasText: 'Aadhaar Card' }).waitFor();
  await page.locator('.doc-title', { hasText: 'PAN scan' }).waitFor();
  await shot('vault-after-upload');
  ok('PDF + PNG uploaded and encrypted; .txt rejected client-side');

  const encFiles = fs.readdirSync(path.join(dataDir, 'files')).filter((f) => f.endsWith('.enc'));
  assert.equal(encFiles.length, 2);
  for (const f of encFiles) assert.ok(!fs.readFileSync(path.join(dataDir, 'files', f)).includes('%PDF'));
  ok('2 ciphertext files on disk, no plaintext PDF header');

  // ---------- search + view toggle
  await page.getByLabel('Search documents').fill('pan');
  await page.locator('.doc-title', { hasText: 'Aadhaar' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.doc').count(), 1);
  await page.getByLabel('Search documents').fill('');
  await page.getByLabel('List view').click();
  await page.locator('.doc-list').waitFor();
  await page.getByLabel('Grid view').click();
  ok('search filters results; grid/list toggle works');

  // ---------- details drawer
  await page.getByRole('button', { name: 'Open Aadhaar Card' }).click();
  const drawer = page.getByRole('dialog', { name: 'Document details' });
  await drawer.getByLabel('Title').waitFor();
  await drawer.getByLabel('Title').fill('Aadhaar');
  await drawer.getByLabel('Document type').fill('Aadhaar');
  await drawer.getByLabel('Issued by').fill('UIDAI');
  await drawer.getByLabel('Document number').fill('1234 5678 9012');
  const soon = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);
  await drawer.getByLabel('Expiry date').fill(soon);
  await drawer.getByLabel('Tags').fill('identity, govt');
  await drawer.getByRole('button', { name: 'Save changes' }).click();
  await toast('Saved');
  await shot('drawer');
  ok('metadata edited and saved');

  await drawer.getByLabel('Close').click();
  await page.locator('.doc-meta .mono', { hasText: 'XXXXXXXX9012' }).waitFor();
  ok('document number is masked in the list (XXXXXXXX9012)');
  await page.getByRole('button', { name: 'Open Aadhaar' }).click();
  await drawer.getByRole('button', { name: 'Reveal' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.drawer input')].some((i) => i.value === '1234 5678 9012'));
  ok('document number revealed on demand');

  // ---------- share
  await drawer.getByRole('button', { name: 'Share', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: /Share/ });
  await dlg.getByLabel('PIN (optional)').fill('4821');
  await dlg.getByRole('button', { name: 'Create link' }).click();
  await dlg.getByLabel('Share link').waitFor();
  shareUrl = await dlg.getByLabel('Share link').inputValue();
  assert.match(shareUrl, /\/s\/[\w-]{20,}$/);
  await shot('share-created');
  ok('PIN-protected share link created');
  await dlg.getByLabel('Close').click();
  await drawer.getByLabel('Close').click();

  // ---------- open the link as an anonymous stranger (fresh browser context)
  const stranger = await browser.newContext({ viewport: { width: 1000, height: 760 } });
  const sp = await stranger.newPage();
  await sp.goto(shareUrl.replace(/^https?:\/\/[^/]+/, BASE));
  await sp.getByRole('heading', { name: 'Enter PIN' }).waitFor();
  await sp.getByLabel('PIN').fill('0000');
  await sp.getByRole('button', { name: 'View document' }).click();
  await sp.getByRole('alert').filter({ hasText: 'Incorrect PIN' }).waitFor();
  await sp.getByLabel('PIN').fill('4821');
  await sp.getByRole('button', { name: 'View document' }).click();
  await sp.getByRole('heading', { name: 'Aadhaar' }).waitFor();
  assert.equal(await sp.getByRole('button', { name: 'Download' }).count(), 0, 'view-only link must not show a download button');
  const body = await sp.locator('body').innerText();
  assert.ok(!body.includes('1234 5678 9012') && !body.includes('XXXX'), 'document number must not be visible to viewers');
  await sp.screenshot({ path: path.join(shots, 'public-share.png') });
  ok('stranger: wrong PIN refused, right PIN opens a view-only page without the document number');

  // ---------- revoke from the owner side
  await page.getByRole('link', { name: 'Shared links' }).click();
  await page.getByText('1 view').first().waitFor();
  await page.getByRole('button', { name: 'Access log' }).click();
  await page.getByText('wrong PIN').waitFor();
  await shot('shares-log');
  ok('owner sees the access log (1 wrong PIN, 1 opened)');
  await page.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await toast('Link revoked');
  await sp.reload();
  await sp.getByRole('heading', { name: 'Link unavailable' }).waitFor();
  ok('revoked link immediately shows "Link unavailable" to the stranger');
  await stranger.close();

  // ---------- dashboard shows expiring doc
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await page.locator('.card', { hasText: 'Expiring soon' }).locator('.strong', { hasText: 'Aadhaar' }).waitFor();
  await shot('dashboard');
  ok('dashboard lists the expiring document');

  // ---------- trash / restore
  await page.getByRole('link', { name: 'My vault' }).click();
  await page.getByLabel('Select PAN scan').check();
  await page.getByRole('button', { name: /Trash/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click();
  await page.locator('.doc-title', { hasText: 'PAN scan' }).waitFor({ state: 'detached' });
  await page.getByRole('link', { name: 'Trash' }).click();
  await page.getByText('PAN scan').waitFor();
  await shot('trash');
  await page.getByRole('button', { name: /Restore/ }).click();
  await toast('Restored');
  ok('bulk trash then restore works');

  // ---------- folders
  await page.getByRole('link', { name: 'My vault' }).click();
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.getByLabel('New folder name').fill('Travel');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Travel' }).waitFor();
  await page.getByText('Nothing here yet').waitFor();
  ok('custom folder created, empty state shown');

  // ---------- activity
  await page.getByRole('link', { name: 'Activity' }).click();
  for (const label of ['Document uploaded', 'Share link created', 'Share link opened', 'Share link revoked', 'Document number revealed', 'Signed in']) {
    await page.locator('.table .badge', { hasText: label }).first().waitFor();
  }
  await shot('activity');
  ok('activity log records uploads, shares, reveals and sign-ins');

  // ---------- settings: password change, dark mode, sessions
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Appearance').selectOption('dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await shot('settings-dark');
  await page.getByLabel('Appearance').selectOption('light');
  await page.getByLabel('Current password').first().fill(PW);
  await page.getByLabel('New password').fill('NewStr0ngPass99!');
  await page.getByRole('button', { name: 'Change password' }).click();
  await toast('Password changed');
  await page.getByText('This device').waitFor();
  ok('dark mode toggles; password changed; current device listed');

  // ---------- 2FA setup in the UI, then sign in with a TOTP code
  const { hotp, base32Decode } = await import(path.join(root, '..', 'server', 'src', 'secure.js'));
  await page.getByRole('button', { name: 'Set up' }).click();
  const secret = (await page.locator('code.secret').innerText()).trim();
  const key = base32Decode(secret);
  await page.getByLabel('Enter the 6-digit code to confirm').fill(hotp(key, Math.floor(Date.now() / 30000)));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await toast('Two-step verification is on');
  ok('2FA enabled from settings with a real TOTP code');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill('NewStr0ngPass99!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Two-step verification' }).waitFor();
  await page.getByLabel('Authentication code').fill(hotp(key, Math.floor(Date.now() / 30000) + 1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('heading', { name: /Asha/ }).waitFor();
  ok('sign-out, then sign-in requires and accepts the authenticator code');

  // ---------- mobile layout
  const mobile = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mp = await mobile.newPage();
  await mp.goto(BASE);
  await mp.getByLabel('Email').fill(EMAIL);
  await mp.getByLabel('Password').fill('NewStr0ngPass99!');
  await mp.getByRole('button', { name: 'Sign in' }).click();
  // Real users simply wait for the next 30 s code; the test resets the anti-replay marker instead.
  app.db.prepare('UPDATE users SET totp_last_step = 0').run();
  await mp.getByLabel('Authentication code').fill(hotp(key, Math.floor(Date.now() / 30000)));
  await mp.getByRole('button', { name: 'Verify' }).click();
  await mp.getByRole('heading', { name: /Asha/ }).waitFor();
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `horizontal overflow on mobile: ${overflow}px`);
  await mp.getByLabel('Menu').click();
  await mp.getByRole('link', { name: 'My vault' }).click();
  await mp.getByRole('heading', { name: 'All documents' }).waitFor();
  assert.ok((await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  await mp.screenshot({ path: path.join(shots, 'mobile-vault.png') });
  ok('mobile layout: no horizontal scroll, menu navigation works');
  await mobile.close();

  assert.deepEqual(errors.filter((e) => !/Failed to load resource.*(400|401|403|404|429)/.test(e)), [], 'unexpected browser console errors');
  ok('no unexpected JavaScript errors in the console');
  console.log(`\nAll ${step} browser checks passed. Screenshots: ${shots}`);
} catch (err) {
  console.error('\nFAILED after step', step, '\n', err);
  await page.screenshot({ path: path.join(shots, 'FAILURE.png') }).catch(() => {});
  console.error('Browser errors so far:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await app.close();
}
