// Records the README demos, one scene per feature. Usage:
//   node demo/record.mjs [scene ...]     (default: all scenes)
// Needs `npm run build`. Demo files are read from DEMO_FILES (default /tmp/demo-files).
// Output per scene: demo/out/<scene>.webm and demo/out/<scene>.json with timing marks.

import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startServer } from '../test/e2e/server.mjs';

const files = process.env.DEMO_FILES || '/tmp/demo-files';
const f = (name) => join(files, name);
const dist = resolve('dist');
const out = resolve('demo/out');
mkdirSync(out, { recursive: true });
const extensionId = [...createHash('sha256').update(dist).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
  .join('');
const editorUrl = `chrome-extension://${extensionId}/editor.html`;

const server = await startServer();
const portal = (params) => `http://127.0.0.1:${server.address().port}/demo/claim.html?${new URLSearchParams(params)}`;
const size = { width: 1280, height: 720 };

/** Extension pages can't load demo scripts, so the cursor is drawn from the test side. */
async function injectCursor(page) {
  await page.evaluate(() => {
    const c = document.createElement('div');
    Object.assign(c.style, {
      position: 'fixed', left: '0', top: '0', width: '22px', height: '22px', margin: '-3px 0 0 -3px',
      zIndex: '2147483647', pointerEvents: 'none', transition: 'transform 0.08s',
      background: "no-repeat center/contain url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 2l15 11-7 1-4 7z' fill='%23111' stroke='%23fff' stroke-width='1.5' stroke-linejoin='round'/%3E%3C/svg%3E\")",
    });
    document.documentElement.append(c);
    addEventListener('mousemove', (e) => {
      c.style.left = `${e.clientX}px`;
      c.style.top = `${e.clientY}px`;
    }, true);
    addEventListener('mousedown', () => (c.style.transform = 'scale(0.85)'), true);
    addEventListener('mouseup', () => (c.style.transform = ''), true);
  });
}

function helpers(page, t0, marks) {
  const pause = (ms) => page.waitForTimeout(ms);
  const glide = (x, y, steps = 26) => page.mouse.move(x, y, { steps });
  const center = async (locator) => {
    const b = await locator.boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const click = async (locator) => {
    const [x, y] = await center(locator);
    await glide(x, y);
    await pause(220);
    await page.mouse.down();
    await pause(90);
    await page.mouse.up();
  };
  const choose = async (locator, paths) => {
    const chooser = page.waitForEvent('filechooser');
    await click(locator);
    await (await chooser).setFiles(paths);
  };
  const typeInto = async (locator, text) => {
    await click(locator);
    await page.keyboard.press('Control+A');
    await page.keyboard.type(text, { delay: 120 });
  };
  const mark = (name) => (marks[name] = (Date.now() - t0) / 1000);
  return { pause, glide, click, choose, typeInto, mark };
}

const panel = (page) => page.locator('[data-fit-to-upload] .card');
const panelButton = (page) => page.locator('[data-fit-to-upload] button.primary');
const panelDone = (page) => page.locator('[data-fit-to-upload] .title.ok');

const scenes = {
  // The portal refuses a video with an error message; the extension reads the limit from it.
  async refused(page, h) {
    await page.goto(portal({ mode: 'refuse', limit: 10e6 }));
    await page.mouse.move(980, 560);
    await h.pause(900);
    await h.choose(page.locator('.pick span'), f('damage-video.mp4'));
    await panel(page).waitFor();
    await h.pause(2200);
    await h.click(panelButton(page));
    h.mark('fastStart');
    await panelDone(page).waitFor({ timeout: 180_000 });
    h.mark('fastEnd');
    await h.glide(860, 300, 30);
    await h.pause(2800);
  },

  // The page states the limit, so the photo is caught before the site sees it.
  async 'before-upload'(page, h) {
    await page.goto(portal({ mode: 'stated', label: 'Photos', hint: 'JPG or PNG, up to 5 MB', lead: 'Attach photos of the damage.' }));
    await page.mouse.move(980, 560);
    await h.pause(900);
    await h.choose(page.locator('.pick span'), f('front-bumper.jpg'));
    await panel(page).waitFor();
    await h.pause(2200);
    await h.click(panelButton(page));
    await panelDone(page).waitFor({ timeout: 60_000 });
    await h.pause(900);
    await h.glide(860, 300, 30);
    await h.pause(2600);
  },

  // The server answers HTTP 413 without saying the limit; the user sets the target.
  async 'pdf-413'(page, h) {
    await page.goto(portal({ mode: 'http', limit: 2e6, label: 'Police report (PDF)', lead: 'Attach the police report for this claim.', accept: 'application/pdf' }));
    await page.mouse.move(980, 560);
    await h.pause(900);
    await h.choose(page.locator('.pick span'), f('police-report.pdf'));
    await panel(page).waitFor();
    await h.pause(2400);
    await h.typeInto(page.locator('[data-fit-to-upload] .target input'), '2');
    await h.pause(500);
    await h.click(panelButton(page));
    await panelDone(page).waitFor({ timeout: 120_000 });
    await page.locator('.state.ok').waitFor({ timeout: 10_000 });
    await h.glide(860, 300, 30);
    await h.pause(2600);
  },

  // Editor: trim with the player, then compress to a target.
  async trim(page, h) {
    await page.goto(editorUrl);
    await injectCursor(page);
    await page.mouse.move(900, 560);
    await h.pause(700);
    await h.choose(page.locator('#drop label.button'), f('damage-video.mp4'));
    await page.locator('#facts dd').nth(2).waitFor();
    await h.pause(900);
    await page.evaluate(() => document.getElementById('video').play());
    await h.pause(2300);
    await page.evaluate(() => document.getElementById('video').pause());
    await h.click(page.locator('#useStart'));
    await h.pause(700);
    // Drag the end handle to about three quarters.
    const range = await page.locator('#rEnd').boundingBox();
    const y = range.y + range.height / 2;
    await h.glide(range.x + range.width - 8, y);
    await h.pause(250);
    await page.mouse.down();
    await page.mouse.move(range.x + range.width * 0.74, y, { steps: 30 });
    await page.mouse.up();
    await h.pause(800);
    await h.typeInto(page.locator('#target'), '4');
    await h.pause(400);
    await h.click(page.locator('#go'));
    h.mark('fastStart');
    await page.locator('#result').waitFor({ state: 'visible', timeout: 180_000 });
    h.mark('fastEnd');
    await h.pause(600);
    const b = await page.locator('#dl').boundingBox();
    await h.glide(b.x + b.width / 2, b.y + b.height / 2);
    await h.pause(2600);
  },

  // Editor: an existing ZIP, recompressed with the media inside shrunk.
  async zip(page, h) {
    await page.goto(editorUrl);
    await injectCursor(page);
    await page.mouse.move(900, 560);
    await h.pause(700);
    await h.choose(page.locator('#drop label.button'), f('claim-48213.zip'));
    await page.locator('#docList tr').first().waitFor();
    await h.pause(1600);
    await h.typeInto(page.locator('#target'), '6');
    await h.pause(500);
    await h.click(page.locator('#go'));
    h.mark('fastStart');
    await page.locator('#result').waitFor({ state: 'visible', timeout: 180_000 });
    h.mark('fastEnd');
    await h.pause(500);
    const b = await page.locator('#dl').boundingBox();
    await h.glide(b.x + b.width / 2, b.y + b.height / 2);
    await h.pause(2600);
  },

  // Editor: several loose files become one ZIP under a target size.
  async 'new-zip'(page, h) {
    await page.goto(editorUrl);
    await injectCursor(page);
    await page.mouse.move(900, 560);
    await h.pause(700);
    await h.choose(page.locator('#drop label.button'), [f('front-bumper.jpg'), f('side-panel.mp4'), f('notes.txt')]);
    await page.locator('#docList tr').first().waitFor();
    await h.pause(1600);
    await h.typeInto(page.locator('#target'), '5');
    await h.pause(400);
    await h.click(page.locator('#lossy'));
    await h.pause(500);
    await h.click(page.locator('#go'));
    h.mark('fastStart');
    await page.locator('#result').waitFor({ state: 'visible', timeout: 180_000 });
    h.mark('fastEnd');
    await h.pause(500);
    const b = await page.locator('#dl').boundingBox();
    await h.glide(b.x + b.width / 2, b.y + b.height / 2);
    await h.pause(2600);
  },
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenes);
for (const name of wanted) {
  const dir = join(out, `rec-${name}`);
  rmSync(dir, { recursive: true, force: true });
  const profile = mkdtempSync(join(tmpdir(), 'ftu-demo-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-sandbox', '--disable-background-networking', '--lang=en-US'],
    viewport: size,
    recordVideo: { dir, size },
  });
  const page = await context.newPage();
  const t0 = Date.now();
  const marks = {};
  await scenes[name](page, helpers(page, t0, marks));
  marks.end = (Date.now() - t0) / 1000;
  await page.close();
  await context.close();
  rmSync(profile, { recursive: true, force: true });
  // The persistent context also records its blank first tab; keep the largest video.
  const videos = readdirSync(dir).filter((v) => v.endsWith('.webm'));
  const biggest = videos.map((v) => join(dir, v)).sort((a, b) => (statSize(b) - statSize(a)))[0];
  renameSync(biggest, join(out, `${name}.webm`));
  rmSync(dir, { recursive: true, force: true });
  writeFileSync(join(out, `${name}.json`), JSON.stringify(marks, null, 2));
  console.log(name, marks);
}
server.close();

function statSize(p) {
  return statSync(p).size;
}
