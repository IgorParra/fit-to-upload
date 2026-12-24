// Limits live in chrome.storage.local on this machine only. Two maps:
// - siteLimits: set by the user in the popup, per origin.
// - learned: read from a site's own rejection message, or confirmed by the user, per field.

export interface Limits {
  siteLimits: Record<string, number>;
  learned: Record<string, number>;
}

export async function loadLimits(): Promise<Limits> {
  const data = await chrome.storage.local.get(['siteLimits', 'learned']);
  return {
    siteLimits: (data.siteLimits as Record<string, number> | undefined) ?? {},
    learned: (data.learned as Record<string, number> | undefined) ?? {},
  };
}

export async function setSiteLimit(origin: string, bytes: number | null): Promise<void> {
  const { siteLimits } = await loadLimits();
  if (bytes === null) delete siteLimits[origin];
  else siteLimits[origin] = bytes;
  await chrome.storage.local.set({ siteLimits });
}

export async function setLearned(fieldKey: string, bytes: number): Promise<void> {
  const { learned } = await loadLimits();
  learned[fieldKey] = bytes;
  await chrome.storage.local.set({ learned });
}

export function learnedFor(learned: Record<string, number>, origin: string): string[] {
  return Object.keys(learned).filter((k) => k.startsWith(origin + '/'));
}

export async function forgetLearned(origin: string): Promise<void> {
  const { learned } = await loadLimits();
  for (const k of learnedFor(learned, origin)) delete learned[k];
  await chrome.storage.local.set({ learned });
}
