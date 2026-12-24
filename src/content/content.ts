// Watches file inputs on every page. Two paths:
// 1. The page states a limit (or one is known): catch the file before the site sees it.
// 2. No limit known: let the site handle it, then react if it refuses the file
//    (error message, alert() or HTTP 413).
// Compression runs here, in the browser. No file or page data is sent anywhere.

import { findLimit, kindOf, looksLikeSizeError, safeTarget, suggestLimit } from '../shared/limits';
import { formatBytes, t } from '../shared/i18n';
import { errorMessage } from '../shared/messages';
import { loadLimits, setLearned, type Limits } from '../shared/storage';
import { Panel, type DoneLine } from './panel';

type Compressor = typeof import('../compress');
let compressor: Promise<Compressor> | null = null;

/** The encoder is about 1.4 MB, so it loads only when a file actually needs compressing. */
function loadCompressor(): Promise<Compressor> {
  compressor ??= import(chrome.runtime.getURL('compressor.js')) as Promise<Compressor>;
  return compressor;
}

const canCompress = (f: File) => kindOf(f.type, f.name) !== 'other';

interface Pick {
  input: HTMLInputElement;
  files: File[];
  at: number;
  key: string;
  handled: boolean;
}

const REJECTION_WINDOW_MS = 20_000;
const panel = new Panel();
const ownEvents = new WeakSet<Event>();
let limits: Limits = { siteLimits: {}, learned: {} };
let lastPick: Pick | null = null;
let busy = false;

void loadLimits().then((l) => (limits = l));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.siteLimits) limits.siteLimits = (changes.siteLimits.newValue as Record<string, number>) ?? {};
  if (changes.learned) limits.learned = (changes.learned.newValue as Record<string, number>) ?? {};
});

chrome.runtime.onMessage.addListener((msg: unknown, _sender, reply) => {
  if (window === window.top && (msg as { type?: string })?.type === 'origin') reply({ origin: location.origin });
});

// ---------- Field identity and stated limits ----------

/** Learned limits are kept per field, so a limit on one field never applies to another. */
function fieldKey(input: HTMLInputElement): string {
  let id: string;
  if (input.id) id = `id:${input.id}`;
  else if (input.name) id = `name:${input.name}`;
  else id = `idx:${[...document.querySelectorAll('input[type=file]')].indexOf(input)}`;
  return `${location.origin}${location.pathname}#${id}`;
}

const SIZE_ATTRS = ['data-max-size', 'data-maxsize', 'data-max-file-size', 'data-max-filesize', 'max-size', 'maxsize'];

function textOf(node: Element | null): string {
  if (!node) return '';
  const text = (node as HTMLElement).innerText ?? node.textContent ?? '';
  return text.length <= 1500 ? text : '';
}

/** A limit the page states next to this field: attributes, label, description, nearby text. */
function statedLimit(input: HTMLInputElement, kind: ReturnType<typeof kindOf>): number | null {
  for (const attr of SIZE_ATTRS) {
    const v = input.getAttribute(attr)?.trim();
    if (!v) continue;
    if (/^\d+$/.test(v)) return Number(v);
    const fromText = findLimit(`max ${v}`, kind);
    if (fromText) return fromText;
  }
  const own = [
    ...[...(input.labels ?? [])].map(textOf),
    input.getAttribute('aria-label') ?? '',
    input.title,
    ...(input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id))),
  ].join(' \n ');
  const fromOwn = findLimit(own, kind);
  if (fromOwn) return fromOwn;
  // Closest container first, so a limit written for another field further up is not used.
  let node = input.parentElement;
  for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
    if (node === document.body) break;
    const limit = findLimit(textOf(node), kind);
    if (limit) return limit;
  }
  return null;
}

function knownLimit(input: HTMLInputElement, key: string, kind: ReturnType<typeof kindOf>): number | null {
  return limits.siteLimits[location.origin] ?? statedLimit(input, kind) ?? limits.learned[key] ?? null;
}

// ---------- Path 1: catch oversized files before the site sees them ----------

document.addEventListener(
  'change',
  (event) => {
    if (ownEvents.has(event)) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.files?.length) return;
    const files = [...input.files];
    const key = fieldKey(input);
    lastPick = { input, files, at: Date.now(), key, handled: false };
    if (busy) return;

    const media = files.filter(canCompress);
    if (media.length === 0) return;
    const kind = kindOf(media[0]!.type, media[0]!.name);
    const limit = knownLimit(input, key, kind);
    if (limit === null) return; // Path 2 takes over if the site refuses the file.
    const tooBig = media.filter((f) => f.size > limit);
    if (tooBig.length === 0) return;

    // The site hasn't seen the files yet. It gets them after the user picks an option.
    event.stopImmediatePropagation();
    lastPick.handled = true;
    panel.ask({
      title: t('titleBefore'),
      reason: t('reasonStated', formatBytes(limit)),
      files: tooBig,
      targetBytes: limit,
      onCompress: (target) => void run(input, files, key, target, false),
      onSendOriginal: () => {
        panel.close();
        resend(input, files);
      },
      onDismiss: () => panel.close(),
    });
  },
  true,
);

// ---------- Path 2: react when the site refuses the file ----------

type Signal = 'message' | 'alert' | 'http413';

function onRejection(signal: Signal, text: string): void {
  const pick = lastPick;
  if (!pick || pick.handled || busy || Date.now() - pick.at > REJECTION_WINDOW_MS) return;
  const media = pick.files.filter(canCompress);
  if (media.length === 0) return;
  pick.handled = true;

  const kind = kindOf(media[0]!.type, media[0]!.name);
  const fromMessage = text ? findLimit(text, kind) : null;
  if (fromMessage) void setLearned(pick.key, fromMessage);
  const known = fromMessage ?? knownLimit(pick.input, pick.key, kind);
  const largest = Math.max(...media.map((f) => f.size));
  const target = known ?? suggestLimit(largest);
  const files = media.filter((f) => f.size > target);
  if (files.length === 0) return;

  let reason: string;
  if (fromMessage) reason = t('reasonMessage', formatBytes(fromMessage));
  else if (known) reason = t('reasonStated', formatBytes(known));
  else if (signal === 'http413') reason = t('reasonHttp');
  else reason = t('reasonUnknown');

  panel.ask({
    title: t('titleRejected'),
    reason,
    files,
    targetBytes: target,
    onCompress: (chosen) => void run(pick.input, pick.files, pick.key, chosen, !fromMessage),
    onDismiss: () => panel.close(),
  });
}

function visible(node: Element): boolean {
  return node.getClientRects().length > 0;
}

/** The "file too big" message inside a changed element, if any. Large containers are searched by child. */
function errorTextIn(node: Element): string | null {
  const text = (node as HTMLElement).innerText ?? node.textContent ?? '';
  if (text.length <= 600) return looksLikeSizeError(text) ? text : null;
  const children = node.querySelectorAll('*');
  for (let i = 0; i < children.length && i < 400; i++) {
    const child = children[i]!;
    const inner = (child as HTMLElement).innerText ?? '';
    if (inner.length <= 300 && visible(child) && looksLikeSizeError(inner)) return inner;
  }
  return null;
}

const observer = new MutationObserver((records) => {
  if (!lastPick || lastPick.handled || Date.now() - lastPick.at > REJECTION_WINDOW_MS) return;
  for (const r of records) {
    const nodes: Node[] = r.type === 'attributes' ? [r.target] : r.type === 'characterData' ? [r.target] : [...r.addedNodes];
    for (const n of nodes) {
      const elNode = n instanceof Element ? n : n.parentElement;
      if (!elNode || elNode.closest('[data-fit-to-upload]') || !visible(elNode)) continue;
      const text = errorTextIn(elNode);
      if (text) {
        onRejection('message', text);
        return;
      }
    }
  }
});

function startObserver(): void {
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
  });
}
startObserver();

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data as { __fitToUpload?: boolean; type?: string; text?: string } | null;
  if (!data?.__fitToUpload) return;
  if (data.type === 'alert' && looksLikeSizeError(data.text ?? '')) onRejection('alert', data.text ?? '');
  else if (data.type === 'http413') onRejection('http413', '');
});

// ---------- Compress and send again ----------

function resend(input: HTMLInputElement, files: File[]): void {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  input.files = dt.files;
  for (const type of ['input', 'change']) {
    const ev = new Event(type, { bubbles: true });
    ownEvents.add(ev);
    input.dispatchEvent(ev);
  }
  // Watch the new upload too: if the site still refuses it, the panel comes back.
  lastPick = { input, files, at: Date.now(), key: fieldKey(input), handled: false };
}

async function run(input: HTMLInputElement, files: File[], key: string, limit: number, remember: boolean): Promise<void> {
  busy = true;
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    panel.close();
  };
  const target = safeTarget(limit);
  const out: File[] = [];
  const lines: DoneLine[] = [];
  try {
    for (const file of files) {
      if (!canCompress(file) || file.size <= limit) {
        out.push(file);
        continue;
      }
      panel.progress(file.name, 0, 1, cancel);
      const { compressFile } = await loadCompressor();
      const small = await compressFile(file, {
        targetBytes: target,
        accept: input.accept,
        signal: controller.signal,
        onProgress: (p, attempt) => panel.progress(file.name, p, attempt, cancel),
      });
      out.push(small);
      lines.push({ name: small.name, before: file.size, after: small.size });
    }
    if (remember) void setLearned(key, limit);
    if (input.isConnected) {
      resend(input, out);
      panel.done(lines, t('doneHint'));
    } else {
      panel.done(lines, t('doneGone'), out.filter((f) => !files.includes(f)));
    }
  } catch (err) {
    if (controller.signal.aborted) return;
    panel.error(errorMessage(err, kindOf(files[0]?.type ?? '', files[0]?.name ?? '')));
  } finally {
    busy = false;
  }
}
