// End-to-end tests in a real Chrome with the built extension loaded.
// Needs `npm run build` and `npm run fixtures` first. Set CHROME_PATH to a Chromium or
// Chrome for Testing binary (branded Chrome no longer loads unpacked extensions from the CLI).

import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startServer } from './server.mjs';

const dist = resolve('dist');
const fixtures = resolve('test/fixtures');
const outDir = join(fixtures, 'out');
mkdirSync(outDir, { recursive: true });
const VIDEO = join(fixtures, 'sample-36mb.mp4');
const PHOTO = join(fixtures, 'photo-gps.jpg');
const CLIP = join(fixtures, 'clip-5s.mp4');
const PDF = join(fixtures, 'photos.pdf');
const ZIP = join(fixtures, 'evidence.zip');
const fx = (name) => join(fixtures, name);
const only = process.argv[2];

// Unpacked extension IDs come from the folder path.
const extensionId = [...createHash('sha256').update(dist).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
  .join('');

const server = await startServer();
const base = `http://127.0.0.1:${server.address().port}`;
const profile = mkdtempSync(join(tmpdir(), 'ftu-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-sandbox', '--disable-background-networking', '--disable-sync', '--no-first-run'],
  viewport: { width: 1280, height: 800 },
});
context.on('page', (p) => p.on('dialog', (d) => d.accept()));

const results = [];
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function test(name, fn) {
  if (only && !name.includes(only)) return;
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  const t0 = Date.now();
  try {
    // Each test starts with no saved or learned limits.
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await page.evaluate(() => chrome.storage.local.clear());
    const note = await fn(page);
    results.push({ name, ok: true, ms: Date.now() - t0, note });
    console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)${note ? ` · ${note}` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0 });
    console.log(`FAIL ${name}: ${err.message}`);
    for (const l of logs.slice(-15)) console.log('   ', l);
    await page.screenshot({ path: join(outDir, `fail-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
  } finally {
    await page.close();
  }
}

const panel = (page) => page.locator('[data-fit-to-upload] .card');
const received = (page) => page.evaluate(() => window.__received);

async function lastFileBytes(page, path) {
  const b64 = await page.evaluate(async () => {
    const f = window.__files.at(-1);
    const bytes = new Uint8Array(await f.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  writeFileSync(path, Buffer.from(b64, 'base64'));
}

async function waitDone(page) {
  await page.locator('[data-fit-to-upload] .title.ok').waitFor({ timeout: 180_000 });
}

function ffprobeTags(path) {
  return execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:format_tags', '-of', 'json', path], { encoding: 'utf8' });
}

function audioCodec(path) {
  return execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', path], { encoding: 'utf8' }).trim();
}

async function editorResult(page, name) {
  await page.locator('#result').waitFor({ state: 'visible', timeout: 240_000 });
  const b64 = await page.evaluate(async () => {
    const res = await fetch(document.getElementById('dl').href);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const path = join(outDir, name);
  const buf = Buffer.from(b64, 'base64');
  writeFileSync(path, buf);
  return { path, size: buf.length, download: await page.getAttribute('#dl', 'download') };
}

async function openEditor(page, files) {
  await page.goto(`chrome-extension://${extensionId}/editor.html`);
  await page.setInputFiles('#file', files);
  await page.locator('#work').waitFor({ state: 'visible' });
}

function hasGps(path) {
  const out = execFileSync('python3', ['-c', `import sys\nfrom PIL import Image\nim=Image.open(sys.argv[1])\nex=im.getexif()\nprint('gps' if ex.get_ifd(0x8825) else 'none')`, path], { encoding: 'utf8' });
  return out.trim() === 'gps';
}

// ---------------------------------------------------------------------------

await test('stated limit: catches a video before the site sees it', async (page) => {
  await page.goto(`${base}/?mode=stated&label=${encodeURIComponent('Photos and videos (max 5 MB)')}`);
  await page.setInputFiles('#photos', VIDEO);
  await panel(page).waitFor();
  assert((await panel(page).innerText()).includes('Too big for this field'), 'wrong panel title');
  assert((await received(page)).length === 0, 'site saw the oversized file');
  const t0 = Date.now();
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const got = await received(page);
  assert(got.length === 1, `site got ${got.length} files`);
  assert(got[0].size <= 5e6, `still too big: ${got[0].size}`);
  assert(got[0].name.endsWith('.mp4'), 'not an mp4');
  const path = join(outDir, 'stated-video.mp4');
  await lastFileBytes(page, path);
  const probe = JSON.parse(ffprobeTags(path));
  const tags = probe.format.tags ?? {};
  assert(!tags.title && !tags.location, `metadata kept: ${JSON.stringify(tags)}`);
  assert(audioCodec(path) === 'aac', `audio is ${audioCodec(path)}`);
  return `35.4 MB to ${(got[0].size / 1e6).toFixed(2)} MB in ${secs} s, AAC audio, title and location removed`;
});

await test('error message: learns the limit from the site', async (page) => {
  await page.goto(`${base}/?mode=message&limit=3000000`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  const text = await panel(page).innerText();
  assert(text.includes('The site refused this file'), 'wrong title');
  assert(text.includes('3.00 MB'), `limit not read from message: ${text}`);
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const got = await received(page);
  assert(got.length === 1 && got[0].size <= 3e6, `not accepted: ${JSON.stringify(got)}`);
  const path = join(outDir, 'message-photo.jpg');
  await lastFileBytes(page, path);
  assert(!hasGps(path), 'GPS EXIF kept');
  return `8.7 MB to ${(got[0].size / 1e6).toFixed(2)} MB, GPS removed`;
});

await test('error message without a limit: user corrects the suggestion', async (page) => {
  await page.goto(`${base}/?mode=message&limit=3000000&error=${encodeURIComponent('Arquivo muito grande.')}`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  assert((await panel(page).innerText()).includes('did not say the limit'), 'should say the limit is unknown');
  await page.fill('[data-fit-to-upload] .target input', '2.5');
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const got = await received(page);
  assert(got.length === 1 && got[0].size <= 2.5e6, `not accepted: ${JSON.stringify(got)}`);
});

await test('alert(): reacts to the dialog', async (page) => {
  await page.goto(`${base}/?mode=alert&limit=4000000&error=${encodeURIComponent('File too large (max 4 MB)')}`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  assert((await panel(page).innerText()).includes('4.00 MB'), 'limit not read from alert');
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const got = await received(page);
  assert(got.length === 1 && got[0].size <= 4e6, `not accepted: ${JSON.stringify(got)}`);
});

await test('HTTP 413: asks for a target, then remembers it for the field', async (page) => {
  const url = `${base}/?mode=http&limit=2000000`;
  await page.goto(url);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  assert((await panel(page).innerText()).includes('HTTP 413'), 'should mention 413');
  await page.fill('[data-fit-to-upload] .target input', '1.5');
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  await page.waitForFunction(() => window.__received.length === 1);
  const got = await received(page);
  assert(got[0].size <= 1.5e6, `server got ${got[0].size}`);
  // Same field, new visit: the remembered limit now catches the file before upload.
  await page.goto(url);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  assert((await panel(page).innerText()).includes('Too big for this field'), 'limit not remembered');
  assert((await received(page)).length === 0, 'site saw the file');
});

await test('field removed after the refusal: offers a download', async (page) => {
  await page.goto(`${base}/?mode=message&limit=3000000&remove=1`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const link = page.locator('[data-fit-to-upload] a.download');
  assert((await link.count()) === 1, 'no download link');
  assert((await link.getAttribute('download')).endsWith('.jpg'), 'wrong file name');
});

await test('learned limits stay on their own field', async (page) => {
  await page.goto(`${base}/?mode=message&limit=3000000&two=1&modeB=stated`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  await page.click('[data-fit-to-upload] .close');
  await page.setInputFiles('#docs', PHOTO);
  await page.waitForFunction(() => window.__received.some((r) => r.field === 'docs'));
  const docs = (await received(page)).find((r) => r.field === 'docs');
  assert(docs.size > 8e6, 'the other field got a compressed file');
  assert(!(await panel(page).isVisible()), 'panel shown for the other field');
});

await test('site limit set in the popup', async (page) => {
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.evaluate((origin) => chrome.storage.local.set({ siteLimits: { [origin]: 2_000_000 } }), base);
  await page.goto(`${base}/?mode=stated`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  assert((await panel(page).innerText()).includes('2.00 MB'), 'site limit not used');
  await page.click('[data-fit-to-upload] .secondary'); // Send original
  await page.waitForFunction(() => window.__received.length === 1);
  assert((await received(page))[0].size > 8e6, '"Send original" did not send the original');
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.evaluate(() => chrome.storage.local.set({ siteLimits: {} }));
});

await test('strict CSP and COEP page', async (page) => {
  await page.goto(`${base}/strict?mode=stated&label=${encodeURIComponent('Fotos (até 5 MB)')}`);
  await page.setInputFiles('#photos', PHOTO);
  await panel(page).waitFor();
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const got = await received(page);
  assert(got.length === 1 && got[0].size <= 5e6, `not accepted: ${JSON.stringify(got)}`);
});

await test('editor: trim with player times, no frames before the start', async (page) => {
  await page.goto(`chrome-extension://${extensionId}/editor.html`);
  await page.setInputFiles('#file', VIDEO);
  await page.locator('#facts dd').nth(1).waitFor();
  await page.evaluate(() => {
    const v = document.getElementById('video');
    return new Promise((r) => {
      v.addEventListener('seeked', r, { once: true });
      v.currentTime = 5;
    });
  });
  await page.click('#useStart');
  await page.evaluate(() => {
    const v = document.getElementById('video');
    return new Promise((r) => {
      v.addEventListener('seeked', r, { once: true });
      v.currentTime = 12;
    });
  });
  await page.click('#useEnd');
  assert((await page.inputValue('#start')) === '0:05.0', `start is ${await page.inputValue('#start')}`);
  await page.fill('#target', '3');
  await page.click('#go');
  await page.locator('#result').waitFor({ state: 'visible', timeout: 180_000 });
  const b64 = await page.evaluate(async () => {
    const res = await fetch(document.getElementById('dl').href);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const path = join(outDir, 'editor-trim.mp4');
  writeFileSync(path, Buffer.from(b64, 'base64'));
  const probe = JSON.parse(ffprobeTags(path));
  const dur = Number(probe.format.duration);
  const size = Buffer.from(b64, 'base64').length;
  assert(size <= 3e6, `size ${size}`);
  assert(Math.abs(dur - 7) < 0.3, `duration ${dur}`);
  assert(audioCodec(path) === 'aac', `editor audio is ${audioCodec(path)}`);
  // The first output frame must match the source at 5 s, not the source at 0 s.
  const frame = (src, t, name) => {
    const p = join(outDir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', 'scale=160:90', p]);
    return p;
  };
  const cmp = execFileSync(
    'python3',
    ['-c', 'import sys\nfrom PIL import Image, ImageChops, ImageStat\na,b,c=[Image.open(p).convert("L") for p in sys.argv[1:4]]\nd=lambda x,y: ImageStat.Stat(ImageChops.difference(x,y)).mean[0]\nprint(f"{d(a,b):.1f} {d(a,c):.1f}")',
      frame(path, 0, 'out0.png'), frame(VIDEO, 5, 'src5.png'), frame(VIDEO, 0, 'src0.png')],
    { encoding: 'utf8' },
  ).trim().split(' ').map(Number);
  assert(cmp[0] < cmp[1], `first frame looks like 0 s, not 5 s (diff to 5 s ${cmp[0]}, to 0 s ${cmp[1]})`);
  return `7.0 s clip, ${(size / 1e6).toFixed(2)} MB`;
});

await test('editor pages cannot reach the network', async (page) => {
  await page.goto(`chrome-extension://${extensionId}/editor.html`);
  const outcome = await page.evaluate(async () => {
    let violation = '';
    document.addEventListener('securitypolicyviolation', (e) => (violation = e.violatedDirective));
    try {
      await fetch('https://example.com/');
      return 'reached';
    } catch {
      await new Promise((r) => setTimeout(r, 100));
      return `blocked:${violation}`;
    }
  });
  assert(outcome === 'blocked:connect-src', `got ${outcome}`);
});

await test('strict CSP page: video audio falls back to Opus', async (page) => {
  await page.goto(`${base}/strict?mode=stated&label=${encodeURIComponent('Videos up to 3 MB')}`);
  await page.setInputFiles('#photos', CLIP);
  await panel(page).waitFor();
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const got = await received(page);
  assert(got.length === 1 && got[0].size <= 3e6, `not accepted: ${JSON.stringify(got)}`);
  const path = join(outDir, 'strict-clip.mp4');
  await lastFileBytes(page, path);
  const codec = audioCodec(path);
  assert(codec === 'opus' || codec === 'aac', `audio is ${codec}`);
  return `audio ${codec}`;
});

await test('PDF on a site field', async (page) => {
  await page.goto(`${base}/?mode=stated&label=${encodeURIComponent('Documents (PDF up to 2 MB)')}`);
  await page.setInputFiles('#photos', PDF);
  await panel(page).waitFor();
  await page.click('[data-fit-to-upload] button.primary');
  await waitDone(page);
  const got = await received(page);
  assert(got.length === 1 && got[0].size <= 2e6 && got[0].name === 'photos.pdf', `not accepted: ${JSON.stringify(got)}`);
  return `10.1 MB to ${(got[0].size / 1e6).toFixed(2)} MB`;
});

await test('editor: PDF keeps pages, text and title, and stays legible', async (page) => {
  await openEditor(page, PDF);
  assert(await page.isChecked('#lossy'), 'image reduction should be on by default');
  await page.fill('#target', '2');
  const t0 = Date.now();
  await page.click('#go');
  const { path, size } = await editorResult(page, 'editor.pdf');
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  assert(size <= 2e6, `size ${size}`);
  assert(await page.isVisible('#openRes'), 'no Open link for the PDF');
  const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
  assert(/Pages:\s+3/.test(info), 'page count changed');
  assert(info.includes('Claim 48213 evidence'), 'title lost');
  assert(execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' }).includes('Front bumper, close-up'), 'text lost');
  // Render both PDFs and compare each page (PSNR in dB).
  execFileSync('pdftoppm', ['-r', '40', '-png', PDF, join(outDir, 'pdf-a')]);
  execFileSync('pdftoppm', ['-r', '40', '-png', path, join(outDir, 'pdf-b')]);
  const psnr = execFileSync('python3', ['-c', `import sys,glob,numpy as np
from PIL import Image
out=[]
for a in sorted(glob.glob(sys.argv[1]+'/pdf-a-*.png')):
    b=a.replace('pdf-a-','pdf-b-')
    x=np.asarray(Image.open(a).convert('RGB'),dtype=float); y=np.asarray(Image.open(b).convert('RGB'),dtype=float)
    mse=((x-y)**2).mean(); out.append(99 if mse==0 else 10*np.log10(255**2/mse))
print(' '.join(f'{v:.1f}' for v in out))`, outDir], { encoding: 'utf8' }).trim().split(' ').map(Number);
  assert(psnr.length === 3 && psnr.every((v) => v > 22), `PSNR ${psnr.join(', ')}`);
  return `10.1 MB to ${(size / 1e6).toFixed(2)} MB in ${secs} s, PSNR ${psnr.join(' / ')} dB`;
});

await test('editor: refuses signed, encrypted and text-only PDFs', async (page) => {
  const cases = [
    ['signed.pdf', 'digital signature'],
    ['encrypted.pdf', 'password'],
    ['text-only.pdf', 'mostly text'],
  ];
  for (const [file, words] of cases) {
    await openEditor(page, fx(file));
    await page.fill('#target', '0.02');
    await page.click('#go');
    await page.locator('#err').waitFor({ state: 'visible', timeout: 60_000 });
    const text = await page.innerText('#err');
    assert(text.includes(words), `${file}: "${text}"`);
  }
});

await test('editor: ZIP with media reaches the target', async (page) => {
  await openEditor(page, ZIP);
  await page.locator('#docList tr').first().waitFor();
  assert((await page.locator('#docList tr').count()) === 3, 'ZIP listing');
  await page.fill('#target', '6');
  await page.click('#go');
  const { path, size } = await editorResult(page, 'editor.zip');
  assert(size <= 6e6, `size ${size}`);
  const list = execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' }).trim().split('\n');
  assert(list.join(',') === 'photo-gps.jpg,clip-5s.mp4,notes.txt', `names ${list}`);
  assert(execFileSync('unzip', ['-tq', path], { encoding: 'utf8' }).includes('No errors'), 'ZIP test failed');
  return `16.9 MB to ${(size / 1e6).toFixed(2)} MB`;
});

await test('editor: creates a ZIP from loose files', async (page) => {
  await openEditor(page, [PHOTO, CLIP, fx('notes.txt')]);
  assert((await page.innerText('#go')) === 'Create ZIP', 'button text');
  assert(!(await page.isChecked('#lossy')), 'media reduction should be off for a new ZIP');
  await page.click('#go');
  const plain = await editorResult(page, 'new.zip');
  assert(plain.download === 'files.zip', `name ${plain.download}`);
  const names = execFileSync('unzip', ['-Z1', plain.path], { encoding: 'utf8' }).trim().split('\n');
  assert(names.length === 3, `names ${names}`);
  await page.fill('#target', '5');
  await page.check('#lossy');
  await page.click('#go');
  const small = await editorResult(page, 'new-small.zip');
  assert(small.size <= 5e6, `size ${small.size}`);
  return `plain ${(plain.size / 1e6).toFixed(1)} MB, with target ${(small.size / 1e6).toFixed(2)} MB`;
});

// ---------------------------------------------------------------------------

await context.close();
server.close();
rmSync(profile, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
