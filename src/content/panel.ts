import { formatBytes, t } from '../shared/i18n';

const CSS = `
:host { all: initial; }
.card {
  position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; box-sizing: border-box;
  width: 360px; max-width: calc(100vw - 32px); padding: 16px;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1f2328;
  background: #fff; border: 1px solid #d0d7de; border-radius: 12px;
  box-shadow: 0 12px 32px rgba(31, 35, 40, 0.18);
  animation: rise 0.18s ease-out;
}
@keyframes rise { from { transform: translateY(8px); opacity: 0; } to { transform: none; opacity: 1; } }
.head { display: flex; align-items: center; gap: 8px; }
.brand { font-size: 12px; font-weight: 600; color: #57606a; letter-spacing: 0.02em; }
.close { margin-left: auto; border: 0; background: none; color: #57606a; font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 4px; border-radius: 6px; }
.close:hover { background: #f3f4f6; }
.title { margin: 10px 0 4px; font-size: 15px; font-weight: 650; }
.reason { margin: 0; color: #57606a; font-size: 13px; }
.files { margin: 10px 0; padding: 8px 10px; background: #f6f8fa; border-radius: 8px; font-size: 13px; }
.file { display: flex; justify-content: space-between; gap: 12px; }
.file + .file { margin-top: 4px; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.size { flex: none; color: #57606a; font-variant-numeric: tabular-nums; }
.size b { color: #1a7f37; font-weight: 650; }
.target { display: flex; align-items: center; gap: 8px; margin: 12px 0; font-size: 13px; }
.target input { width: 76px; padding: 5px 8px; font: inherit; color: inherit; border: 1px solid #d0d7de; border-radius: 6px; }
.actions { display: flex; gap: 8px; margin-top: 12px; }
button.primary, button.secondary { font: inherit; font-weight: 600; padding: 8px 12px; border-radius: 8px; cursor: pointer; }
button.primary { color: #fff; background: #0f766e; border: 1px solid #0f766e; }
button.primary:hover { background: #115e59; }
button.secondary { color: #1f2328; background: #fff; border: 1px solid #d0d7de; }
button.secondary:hover { background: #f6f8fa; }
.bar { height: 6px; margin: 12px 0 6px; background: #e3ecee; border-radius: 3px; overflow: hidden; }
.bar > div { height: 100%; width: 0; background: #0f766e; transition: width 0.2s; }
.status { font-size: 13px; color: #57606a; font-variant-numeric: tabular-nums; }
.ok { color: #1a7f37; }
.err { color: #cf222e; }
.hint { margin: 8px 0 0; font-size: 13px; color: #57606a; }
a.download { display: block; margin-top: 4px; color: #0f766e; font-size: 13px; }
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

export function logo(size = 20): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  const rect = document.createElementNS(SVG_NS, 'rect');
  for (const [k, v] of Object.entries({ x: '1', y: '1', width: '22', height: '22', rx: '6', fill: '#0f766e' })) rect.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  for (const [k, v] of Object.entries({
    d: 'M8 5.5l4 4 4-4M8 18.5l4-4 4 4M6.5 12h11',
    fill: 'none',
    stroke: '#fff',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }))
    path.setAttribute(k, v);
  svg.append(rect, path);
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface AskOptions {
  title: string;
  reason: string;
  files: File[];
  targetBytes: number;
  onCompress: (targetBytes: number) => void;
  /** Only when the site has not seen the file yet. */
  onSendOriginal?: () => void;
  onDismiss: () => void;
}

export interface DoneLine {
  name: string;
  before: number;
  after: number;
}

/** The card shown on the page. Lives in a shadow root so page styles can't reach it. */
export class Panel {
  private host: HTMLElement | null = null;
  private card: HTMLElement | null = null;
  private onClose: (() => void) | null = null;

  get open(): boolean {
    return this.host !== null && this.host.isConnected;
  }

  private mount(onClose: () => void): HTMLElement {
    this.onClose = onClose;
    if (!this.host || !this.host.isConnected) {
      this.host = el('div');
      this.host.setAttribute('data-fit-to-upload', '');
      const root = this.host.attachShadow({ mode: 'open' });
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS);
        root.adoptedStyleSheets = [sheet];
      } catch {
        root.append(el('style', undefined, CSS));
      }
      this.card = el('div', 'card');
      this.card.setAttribute('role', 'dialog');
      this.card.setAttribute('aria-live', 'polite');
      root.append(this.card);
      document.documentElement.append(this.host);
    }
    const card = this.card!;
    card.replaceChildren();
    delete card.dataset.state;
    const head = el('div', 'head');
    const close = el('button', 'close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', t('btnClose'));
    close.addEventListener('click', () => this.onClose?.());
    head.append(logo(), el('span', 'brand', t('extName')), close);
    card.append(head);
    return card;
  }

  ask(o: AskOptions): void {
    const card = this.mount(o.onDismiss);
    card.append(el('p', 'title', o.title), el('p', 'reason', o.reason));
    const list = el('div', 'files');
    for (const f of o.files) {
      const row = el('div', 'file');
      row.append(el('span', 'name', f.name), el('span', 'size', formatBytes(f.size)));
      list.append(row);
    }
    const target = el('label', 'target');
    const input = el('input');
    input.type = 'number';
    input.min = '0.1';
    input.step = '0.1';
    input.value = String(Math.round((o.targetBytes / 1e6) * 10) / 10);
    input.setAttribute('aria-label', t('targetLabel'));
    target.append(el('span', undefined, t('targetLabel')), input, el('span', undefined, 'MB'));

    const actions = el('div', 'actions');
    const go = el('button', 'primary', t('btnCompressSend'));
    go.type = 'button';
    go.addEventListener('click', () => {
      const mb = Number(input.value.replace(',', '.'));
      if (Number.isFinite(mb) && mb > 0) o.onCompress(Math.round(mb * 1e6));
      else input.focus();
    });
    const second = el('button', 'secondary', o.onSendOriginal ? t('btnSendOriginal') : t('btnDismiss'));
    second.type = 'button';
    second.addEventListener('click', () => (o.onSendOriginal ?? o.onDismiss)());
    actions.append(go, second);
    card.append(list, target, actions);
  }

  progress(fileName: string, fraction: number, attempt: number, onCancel: () => void): void {
    if (!this.card || this.card.dataset.state !== 'progress') {
      const card = this.mount(onCancel);
      card.dataset.state = 'progress';
      const bar = el('div', 'bar');
      bar.append(el('div'));
      const cancel = el('button', 'secondary', t('btnCancel'));
      cancel.type = 'button';
      cancel.addEventListener('click', onCancel);
      const actions = el('div', 'actions');
      actions.append(cancel);
      card.append(el('p', 'title', t('workingTitle')), bar, el('div', 'status'), actions);
    }
    const pct = String(Math.round(fraction * 100));
    (this.card!.querySelector('.bar > div') as HTMLElement).style.width = `${pct}%`;
    this.card!.querySelector('.status')!.textContent =
      attempt > 1 ? t('workingRetry', [fileName, pct]) : t('working', [fileName, pct]);
  }

  done(lines: DoneLine[], hint: string, downloads: File[] = []): void {
    const card = this.mount(() => this.close());
    card.dataset.state = 'done';
    card.append(el('p', 'title ok', t('doneTitle')));
    const list = el('div', 'files');
    for (const l of lines) {
      const row = el('div', 'file');
      const size = el('span', 'size');
      const now = el('b', undefined, formatBytes(l.after));
      size.append(now, document.createTextNode(` ${t('wasSize', formatBytes(l.before))}`));
      row.append(el('span', 'name', l.name), size);
      list.append(row);
    }
    card.append(list, el('p', 'hint', hint));
    for (const f of downloads) {
      const a = el('a', 'download', t('download', f.name));
      a.href = URL.createObjectURL(f);
      a.download = f.name;
      card.append(a);
    }
  }

  error(message: string): void {
    const card = this.mount(() => this.close());
    card.dataset.state = 'error';
    card.append(el('p', 'title err', t('errorTitle')), el('p', 'reason', message));
  }

  close(): void {
    this.host?.remove();
    this.host = null;
    this.card = null;
    this.onClose = null;
  }
}
