// Pure helpers to find upload size limits in text. No DOM, no chrome.* APIs,
// so they run in unit tests as well as in the extension.

export type MediaKind = 'video' | 'image' | 'pdf' | 'zip' | 'other';

export interface LimitMatch {
  bytes: number;
  index: number;
  context: string;
}

/** Lowercase, strip accents and collapse whitespace, so "Até 5 MB" reads as "ate 5 mb". */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const NUM = String.raw`(\d{1,5}(?:[.,]\d{1,3})?)`;
const UNIT = String.raw`(kib|mib|gib|kb|mb|gb|kilobytes?|megabytes?|megas?|gigabytes?|gigas?)\b`;

// Words that come right BEFORE the size: "max 5 MB", "até 10 MB", "file size limit: 2 GB".
const BEFORE = [
  String.raw`max(?:imum)? ?(?:file ?)?size(?: allowed| permitted)?(?: is| of)?`,
  String.raw`(?:file )?size limit(?: is| of)?`,
  String.raw`tamanho maximo(?: permitido)?(?: de| do arquivo| por arquivo| dos arquivos)?(?: e| de)?`,
  String.raw`limite de tamanho(?: e| de)?`,
  String.raw`max(?:imum|imo|ima)?`,
  String.raw`no maximo`,
  String.raw`ate`,
  String.raw`up ?to`,
  String.raw`limit(?:e|ed)?(?: de| of| to| is| e)?`,
  String.raw`no (?:larger|bigger|more) than`,
  String.raw`not (?:exceed|be larger than|be bigger than)`,
  String.raw`(?:less|smaller) than`,
  String.raw`menor(?:es)? (?:que|do que)`,
  String.raw`nao (?:pode|deve|podem|devem) (?:exceder|ultrapassar|passar de|ter mais (?:de|que))`,
  String.raw`exceed(?:s|ed|ing)?(?: the limit of| the maximum of)?`,
  String.raw`excede(?:r|u|m)?(?: o limite de| o maximo de)?`,
  String.raw`ultrapassa(?:r|ou|m)?(?: o limite de| o maximo de)?`,
];

// Words that come right AFTER the size: "5 MB max", "(10MB limit)". Only spaces or "(" may sit
// in between, so "84MiB). Max filesize" is not read as an 84 MiB limit.
const AFTER = String.raw`(?:max(?:imum|imo|ima)?|no maximo|limit(?:e)?)\b`;

const BEFORE_RE = new RegExp(String.raw`\b(?:${BEFORE.join('|')})\s*[.:=(]?\s*(?:de |of |is |e |em )?${NUM}\s*${UNIT}`, 'g');
const AFTER_RE = new RegExp(String.raw`${NUM}\s*${UNIT}\s*\(?\s*${AFTER}`, 'g');

export function unitToBytes(unit: string): number {
  const u = unit.toLowerCase();
  if (u.startsWith('kib')) return 1024;
  if (u.startsWith('mib')) return 1024 ** 2;
  if (u.startsWith('gib')) return 1024 ** 3;
  if (u.startsWith('k')) return 1e3;
  if (u.startsWith('g')) return 1e9;
  return 1e6; // mb, mega, megabyte
}

export function toBytes(num: string, unit: string): number {
  return Math.round(Number(num.replace(',', '.')) * unitToBytes(unit));
}

/** Every size limit stated in the text, in order of appearance. */
export function findLimits(text: string): LimitMatch[] {
  const t = normalize(text);
  const found = new Map<number, { bytes: number; index: number; end: number }>();
  for (const re of [BEFORE_RE, AFTER_RE]) {
    re.lastIndex = 0;
    for (let m = re.exec(t); m; m = re.exec(t)) {
      const bytes = toBytes(m[1]!, m[2]!);
      if (bytes > 0 && !found.has(m.index)) found.set(m.index, { bytes, index: m.index, end: m.index + m[0].length });
    }
  }
  const sorted = [...found.values()].sort((a, b) => a.index - b.index);
  // Context runs from the end of the previous match, so "images up to 5 MB. videos up to
  // 100 MB" ties each limit to its own kind.
  return sorted.map((m, i) => ({
    bytes: m.bytes,
    index: m.index,
    context: t.slice(Math.max(i > 0 ? sorted[i - 1]!.end : 0, m.index - 60), m.end),
  }));
}

const KIND_WORDS: Record<Exclude<MediaKind, 'other'>, RegExp> = {
  video: /\bvideos?\b|\bmp4\b|\bmov\b/,
  image: /\bimage(?:m|ns|s)?\b|\bfotos?\b|\bphotos?\b|\bpictures?\b|\bjpe?g\b|\bpng\b/,
  pdf: /\bpdfs?\b|\bdocument(?:o|os|s)?\b/,
  zip: /\bzip\b|\bcompactad|\bcompressed\b|\barchives?\b/,
};

/**
 * The limit that applies to a file of this kind. When the text names a limit per kind
 * ("images up to 5 MB, videos up to 100 MB"), the matching one wins; otherwise the smallest.
 */
export function findLimit(text: string, kind: MediaKind = 'other'): number | null {
  const matches = findLimits(text);
  if (matches.length === 0) return null;
  if (kind !== 'other') {
    const own = matches.filter((m) => KIND_WORDS[kind].test(m.context));
    if (own.length > 0) return Math.min(...own.map((m) => m.bytes));
  }
  return Math.min(...matches.map((m) => m.bytes));
}

const SIZE_ERROR_RE =
  /too (?:large|big)|file (?:is )?(?:larger|bigger)|exceed(?:s|ed|ing)?\b|muito grande|grande demais|excede|ultrapass|acima do limite|above the limit|over the limit|tamanho maximo|limite de tamanho|max(?:imum)? (?:allowed )?(?:file ?)?size|size limit|request entity too large|payload too large/;

/** True when a message reads like "file too big". */
export function looksLikeSizeError(text: string): boolean {
  const t = normalize(text);
  return t.length > 0 && t.length < 600 && SIZE_ERROR_RE.test(t);
}

const COMMON_LIMITS_MB = [1, 2, 3, 5, 8, 10, 15, 16, 20, 25, 30, 50, 64, 100, 128, 200, 250, 500, 1000, 2000];

/** A guess for sites that refuse a file without saying the limit. The user can correct it. */
export function suggestLimit(fileBytes: number): number {
  const candidates = COMMON_LIMITS_MB.map((mb) => mb * 1e6).filter((b) => b < fileBytes * 0.9);
  return candidates.length > 0 ? candidates[candidates.length - 1]! : Math.floor(fileBytes / 2);
}

/** Aim a little under the limit to leave room for rounding and multipart overhead. */
export function safeTarget(limitBytes: number): number {
  return Math.floor(limitBytes * 0.97);
}

export function kindOf(type: string, name = ''): MediaKind {
  if (type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(name)) return 'video';
  if (/^image\/(jpeg|png|webp)$/.test(type) || /\.(jpe?g|png|webp)$/i.test(name)) return 'image';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (/^application\/(x-)?zip(-compressed)?$/.test(type) || /\.zip$/i.test(name)) return 'zip';
  return 'other';
}
