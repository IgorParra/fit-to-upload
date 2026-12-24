import { localizePage, t } from '../shared/i18n';
import { forgetLearned, learnedFor, loadLimits, setSiteLimit } from '../shared/storage';

localizePage();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const limitInput = $<HTMLInputElement>('limit');

$('openEditor').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
  window.close();
});

async function currentOrigin(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return null;
  try {
    const reply = (await chrome.tabs.sendMessage(tab.id, { type: 'origin' })) as { origin?: string } | undefined;
    return reply?.origin ?? null;
  } catch {
    return null; // No content script here (browser pages, the Web Store, tabs opened before install).
  }
}

async function render(origin: string): Promise<void> {
  const { siteLimits, learned } = await loadLimits();
  const saved = siteLimits[origin];
  limitInput.value = saved ? String(Math.round((saved / 1e6) * 10) / 10) : '';
  const n = learnedFor(learned, origin).length;
  $('learned').textContent = n > 0 ? t('learnedCount', String(n)) : t('learnedNone');
  $('forget').hidden = n === 0;
}

void (async () => {
  const origin = await currentOrigin();
  if (!origin || origin === 'null') {
    $('na').hidden = false;
    return;
  }
  $('site').hidden = false;
  $('host').textContent = new URL(origin).host;
  await render(origin);

  $('save').addEventListener('click', async () => {
    const mb = Number(limitInput.value.replace(',', '.'));
    if (!Number.isFinite(mb) || mb <= 0) return limitInput.focus();
    await setSiteLimit(origin, Math.round(mb * 1e6));
    await render(origin);
  });
  $('clear').addEventListener('click', async () => {
    await setSiteLimit(origin, null);
    await render(origin);
  });
  $('forget').addEventListener('click', async () => {
    await forgetLearned(origin);
    await render(origin);
  });
})();
