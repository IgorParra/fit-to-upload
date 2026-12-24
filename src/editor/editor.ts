import { compressFile, isDirectory, listZip, makeZip, probeVideo } from '../compress';
import { formatBytes, formatTime, localizePage, t } from '../shared/i18n';
import { kindOf } from '../shared/limits';
import { errorMessage } from '../shared/messages';

// The editor's CSP blocks blob: workers, so point Mediabunny and the AAC encoder at the
// worker files shipped with the extension.
const g = globalThis as unknown as Record<symbol, string>;
g[Symbol.for('mediabunny:workerUrl')] = chrome.runtime.getURL('vendor/mediabunny.worker.js');
g[Symbol.for('@mediabunny/aac-encoder:workerUrl')] = chrome.runtime.getURL('vendor/mediabunny-aac-encoder.worker.js');

type Mode = 'video' | 'image' | 'pdf' | 'zip' | 'newzip';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const drop = $('drop');
const dropErr = $('dropErr');
const work = $('work');
const fileInput = $<HTMLInputElement>('file');
const media = $('media');
const video = $<HTMLVideoElement>('video');
const image = $<HTMLImageElement>('image');
const doc = $('doc');
const docText = $('docText');
const docList = $<HTMLTableElement>('docList');
const trimBox = $('trim');
const rStart = $<HTMLInputElement>('rStart');
const rEnd = $<HTMLInputElement>('rEnd');
const sel = $('sel');
const startInput = $<HTMLInputElement>('start');
const endInput = $<HTMLInputElement>('end');
const selInfo = $('selInfo');
const nameEl = $('name');
const facts = $('facts');
const target = $<HTMLInputElement>('target');
const lossyRow = $('lossyRow');
const lossy = $<HTMLInputElement>('lossy');
const lossyText = $('lossyText');
const go = $<HTMLButtonElement>('go');
const prog = $('prog');
const progBar = prog.querySelector('.bar > div') as HTMLElement;
const progText = $('progText');
const errEl = $('err');
const result = $('result');
const rSize = $('rSize');
const rWas = $('rWas');
const rVideo = $<HTMLVideoElement>('rVideo');
const rImage = $<HTMLImageElement>('rImage');
const notes = $('notes');
const dl = $<HTMLAnchorElement>('dl');
const openRes = $<HTMLAnchorElement>('openRes');

localizePage();

let mode: Mode = 'video';
let files: File[] = [];
let duration = 0;
let start = 0;
let end = 0;
let controller: AbortController | null = null;
const urls: string[] = [];

function objectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  return url;
}

function addFact(label: string, value: string): void {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  facts.append(dt, dd);
}

function addRow(name: string, size: string): void {
  const tr = docList.insertRow();
  tr.insertCell().textContent = name;
  tr.insertCell().textContent = size;
}

function parseTime(text: string): number | null {
  const s = text.trim().replace(',', '.');
  const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  return Number(m[1] ?? 0) * 60 + Number(m[2]);
}

function renderTrim(): void {
  const k = 1000 / Math.max(duration, 0.001);
  rStart.value = String(Math.round(start * k));
  rEnd.value = String(Math.round(end * k));
  sel.style.left = `${(start / duration) * 100}%`;
  sel.style.right = `${100 - (end / duration) * 100}%`;
  startInput.value = formatTime(start);
  endInput.value = formatTime(end);
  selInfo.textContent = t('selection', [formatTime(end - start), (end - start).toFixed(1)]);
}

function setTrim(s: number, e: number): void {
  start = Math.max(0, Math.min(s, duration - 0.1));
  end = Math.min(duration, Math.max(e, start + 0.1));
  renderTrim();
}

function showError(message: string): void {
  errEl.textContent = message;
  errEl.hidden = false;
}

function resetOutput(): void {
  result.hidden = true;
  errEl.hidden = true;
  prog.hidden = true;
  notes.hidden = true;
  openRes.hidden = true;
  rVideo.removeAttribute('src');
  rImage.removeAttribute('src');
}

function modeFor(list: File[]): Mode {
  if (list.length > 1) return 'newzip';
  const kind = kindOf(list[0]!.type, list[0]!.name);
  return kind === 'other' ? 'newzip' : kind;
}

async function open(list: File[]): Promise<void> {
  if (list.length === 0) return;
  files = list;
  mode = modeFor(list);
  while (urls.length) URL.revokeObjectURL(urls.pop()!);
  resetOutput();
  drop.hidden = true;
  work.hidden = false;
  facts.replaceChildren();
  docList.replaceChildren();

  const total = list.reduce((n, f) => n + f.size, 0);
  nameEl.textContent = mode === 'newzip' ? t('newZipTitle', String(list.length)) : list[0]!.name;
  addFact(t('factSize'), formatBytes(total));

  media.hidden = mode !== 'video' && mode !== 'image';
  video.hidden = mode !== 'video';
  image.hidden = mode !== 'image';
  trimBox.hidden = mode !== 'video';
  doc.hidden = !media.hidden;
  lossyRow.hidden = mode !== 'pdf' && mode !== 'zip' && mode !== 'newzip';
  lossy.checked = mode !== 'newzip';
  lossyText.textContent = t(mode === 'pdf' ? 'lossyPdf' : 'lossyZip');
  go.textContent = t(mode === 'newzip' ? 'btnCreateZip' : 'btnCompress');
  target.placeholder = mode === 'newzip' ? t('targetNone') : '';
  target.value = mode === 'newzip' ? '' : String(Math.max(0.5, Math.round((total / 1e6 / 2) * 10) / 10));

  const file = list[0]!;
  if (mode === 'video') {
    video.src = objectUrl(file);
    try {
      const info = await probeVideo(file);
      duration = info.durationSec;
      addFact(t('factDuration'), formatTime(duration));
      addFact(t('factResolution'), `${info.width} × ${info.height}`);
      if (info.fps) addFact(t('factFrameRate'), `${Math.round(info.fps)} fps`);
      setTrim(0, duration);
    } catch {
      showError(t('errDecode'));
    }
  } else if (mode === 'image') {
    image.src = objectUrl(file);
    await image.decode().catch(() => undefined);
    addFact(t('factResolution'), `${image.naturalWidth} × ${image.naturalHeight}`);
  } else if (mode === 'pdf') {
    docText.textContent = t('pdfInfo');
  } else if (mode === 'zip') {
    try {
      const archive = await listZip(file);
      const entries = archive.entries.filter((e) => !isDirectory(e));
      addFact(t('factFiles'), String(entries.length));
      docText.textContent = t('zipInfo');
      for (const e of [...entries].sort((a, b) => b.size - a.size).slice(0, 12)) addRow(e.name, formatBytes(e.size));
    } catch (err) {
      showError(errorMessage(err));
    }
  } else {
    addFact(t('factFiles'), String(list.length));
    docText.textContent = t('newZipInfo');
    for (const f of list) addRow(f.name, formatBytes(f.size));
  }
}

async function run(): Promise<void> {
  if (files.length === 0) return;
  if (controller) {
    controller.abort();
    return;
  }
  const raw = target.value.trim().replace(',', '.');
  const mb = raw === '' ? null : Number(raw);
  if ((mb === null && mode !== 'newzip') || (mb !== null && (!Number.isFinite(mb) || mb <= 0))) {
    target.focus();
    return;
  }
  const targetBytes = mb === null ? undefined : Math.round(mb * 1e6);
  resetOutput();
  controller = new AbortController();
  go.textContent = t('btnCancel');
  prog.hidden = false;
  progBar.style.width = '0%';
  const label = mode === 'newzip' ? t('newZipName') : files[0]!.name;
  progText.textContent = t('working', [label, '0']);
  const onProgress = (p: number, attempt: number) => {
    const pct = String(Math.round(p * 100));
    progBar.style.width = `${pct}%`;
    progText.textContent = attempt > 1 ? t('workingRetry', [label, pct]) : t('working', [label, pct]);
  };
  let skipped: string[] = [];
  const began = performance.now();
  const before = files.reduce((n, f) => n + f.size, 0);
  try {
    let out: File;
    if (mode === 'newzip') {
      out = await makeZip(files, t('newZipName'), {
        targetBytes,
        lossy: lossy.checked,
        onProgress,
        onSkipped: (s) => (skipped = s),
        signal: controller.signal,
      });
    } else {
      const trimmed = mode === 'video' && (start > 0.05 || end < duration - 0.05);
      out = await compressFile(files[0]!, {
        targetBytes: targetBytes!,
        trim: trimmed ? { start, end } : undefined,
        lossy: lossy.checked,
        onProgress,
        onSkipped: (s) => (skipped = s),
        signal: controller.signal,
      });
    }
    const secs = ((performance.now() - began) / 1000).toFixed(1);
    prog.hidden = true;
    result.hidden = false;
    rSize.textContent = formatBytes(out.size);
    rWas.textContent = t('resultWas', [formatBytes(before), secs]);
    if (out === files[0] && mode !== 'newzip') {
      notes.textContent = t('alreadySmall');
      notes.hidden = false;
    } else if (skipped.length > 0) {
      notes.textContent = t('skippedNote', skipped.join(', '));
      notes.hidden = false;
    }
    const url = objectUrl(out);
    dl.href = url;
    dl.download = out.name;
    rVideo.hidden = mode !== 'video';
    rImage.hidden = mode !== 'image';
    if (mode === 'video') rVideo.src = url;
    if (mode === 'image') rImage.src = url;
    if (mode === 'pdf') {
      openRes.href = url;
      openRes.hidden = false;
    }
  } catch (err) {
    prog.hidden = true;
    if (!controller.signal.aborted) showError(errorMessage(err, kindOf(files[0]!.type, files[0]!.name)));
  } finally {
    controller = null;
    go.textContent = t(mode === 'newzip' ? 'btnCreateZip' : 'btnCompress');
  }
}

function pick(list: FileList | null | undefined): void {
  if (list && list.length > 0) void open([...list]);
}

fileInput.addEventListener('change', () => {
  pick(fileInput.files);
  fileInput.value = '';
});

for (const type of ['dragenter', 'dragover'] as const) {
  document.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
}
document.addEventListener('dragleave', () => drop.classList.remove('over'));
document.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const items = [...(e.dataTransfer?.items ?? [])];
  dropErr.hidden = true;
  if (items.some((i) => i.webkitGetAsEntry()?.isDirectory)) {
    dropErr.textContent = t('errFolder');
    dropErr.hidden = false;
    drop.hidden = false;
    work.hidden = true;
    return;
  }
  pick(e.dataTransfer?.files);
});

$('other').addEventListener('click', () => fileInput.click());
go.addEventListener('click', () => void run());

rStart.addEventListener('input', () => {
  setTrim((Number(rStart.value) / 1000) * duration, end);
  video.currentTime = start;
});
rEnd.addEventListener('input', () => {
  setTrim(start, (Number(rEnd.value) / 1000) * duration);
  video.currentTime = end;
});
$('useStart').addEventListener('click', () => setTrim(video.currentTime, end));
$('useEnd').addEventListener('click', () => setTrim(start, video.currentTime));
startInput.addEventListener('change', () => {
  const v = parseTime(startInput.value);
  if (v === null) return renderTrim();
  setTrim(v, end);
  video.currentTime = start;
});
endInput.addEventListener('change', () => {
  const v = parseTime(endInput.value);
  if (v === null) return renderTrim();
  setTrim(start, v);
  video.currentTime = end;
});

