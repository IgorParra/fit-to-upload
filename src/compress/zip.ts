// A small ZIP reader and writer. It keeps what generic libraries tend to drop: dates,
// Unix permissions, comments and extra fields (where extended timestamps live).
// Pure TypeScript plus fflate's deflate, so it also runs in Node for unit tests.

import { deflateSync, inflateSync } from 'fflate';
import { CompressionError } from './errors';

export interface ZipEntry {
  name: string;
  nameBytes: Uint8Array;
  versionMadeBy: number;
  versionNeeded: number;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compSize: number;
  size: number;
  centralExtra: Uint8Array;
  localExtra: Uint8Array;
  comment: Uint8Array;
  internalAttr: number;
  externalAttr: number;
  dataOffset: number;
}

export interface ZipArchive {
  entries: ZipEntry[];
  comment: Uint8Array;
}

const MAX_ENTRY_BYTES = 1e9;
const MAX_ARCHIVE_BYTES = 0xffffffff;
const MAX_ENTRIES = 65_000;

// ---------- CRC-32 ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Incremental: pass the previous result to continue a running checksum. */
export function crc32(data: Uint8Array, prev = 0): number {
  let c = ~prev >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

// ---------- Reading ----------

async function bytesAt(blob: Blob, start: number, length: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
}

function decodeName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder().decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('latin1').decode(bytes);
  }
}

/** Removes the Zip64 extra field (id 1). This writer never needs it. */
export function stripZip64Extra(extra: Uint8Array): Uint8Array {
  const keep: Uint8Array[] = [];
  let i = 0;
  while (i + 4 <= extra.length) {
    const id = extra[i]! | (extra[i + 1]! << 8);
    const len = extra[i + 2]! | (extra[i + 3]! << 8);
    if (id !== 1) keep.push(extra.subarray(i, i + 4 + len));
    i += 4 + len;
  }
  return concat(keep);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function readZip(blob: Blob): Promise<ZipArchive> {
  const tailLen = Math.min(blob.size, 22 + 65535);
  const tail = await bytesAt(blob, blob.size - tailLen, tailLen);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new CompressionError('decode-failed');
  if (eocd >= 20 && tv.getUint32(eocd - 20, true) === 0x07064b50) throw new CompressionError('zip64');
  const count = tv.getUint16(eocd + 10, true);
  const cdSize = tv.getUint32(eocd + 12, true);
  const cdOffset = tv.getUint32(eocd + 16, true);
  const commentLen = tv.getUint16(eocd + 20, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new CompressionError('zip64');
  if (cdOffset + cdSize > blob.size) throw new CompressionError('decode-failed');
  const comment = tail.slice(eocd + 22, eocd + 22 + commentLen);

  const cd = await bytesAt(blob, cdOffset, cdSize);
  const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || dv.getUint32(p, true) !== 0x02014b50) throw new CompressionError('decode-failed');
    const flags = dv.getUint16(p + 8, true);
    if (flags & 1) throw new CompressionError('zip-protected');
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const cmtLen = dv.getUint16(p + 32, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const localOffset = dv.getUint32(p + 42, true);
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new CompressionError('zip64');
    const nameBytes = cd.slice(p + 46, p + 46 + nameLen);
    const entry: ZipEntry = {
      name: decodeName(nameBytes, (flags & 0x800) !== 0),
      nameBytes,
      versionMadeBy: dv.getUint16(p + 4, true),
      versionNeeded: dv.getUint16(p + 6, true),
      flags,
      method: dv.getUint16(p + 10, true),
      dosTime: dv.getUint16(p + 12, true),
      dosDate: dv.getUint16(p + 14, true),
      crc: dv.getUint32(p + 16, true),
      compSize,
      size,
      centralExtra: stripZip64Extra(cd.slice(p + 46 + nameLen, p + 46 + nameLen + extraLen)),
      localExtra: new Uint8Array(0),
      comment: cd.slice(p + 46 + nameLen + extraLen, p + 46 + nameLen + extraLen + cmtLen),
      internalAttr: dv.getUint16(p + 36, true),
      externalAttr: dv.getUint32(p + 38, true),
      dataOffset: 0,
    };
    const local = await bytesAt(blob, localOffset, 30);
    const lv = new DataView(local.buffer, local.byteOffset, local.byteLength);
    if (local.length < 30 || lv.getUint32(0, true) !== 0x04034b50) throw new CompressionError('decode-failed');
    const lNameLen = lv.getUint16(26, true);
    const lExtraLen = lv.getUint16(28, true);
    entry.localExtra = stripZip64Extra(await bytesAt(blob, localOffset + 30 + lNameLen, lExtraLen));
    entry.dataOffset = localOffset + 30 + lNameLen + lExtraLen;
    if (entry.dataOffset + compSize > blob.size) throw new CompressionError('decode-failed');
    entries.push(entry);
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return { entries, comment };
}

export const isDirectory = (e: ZipEntry) => e.name.endsWith('/');

/** The entry's contents, or null when it can't be read safely (unknown method, bad size or CRC). */
export async function extract(blob: Blob, e: ZipEntry): Promise<Uint8Array | null> {
  if (e.size > MAX_ENTRY_BYTES) return null;
  const raw = await bytesAt(blob, e.dataOffset, e.compSize);
  let data: Uint8Array;
  try {
    if (e.method === 0) data = raw;
    else if (e.method === 8) data = inflateSync(raw, { out: new Uint8Array(e.size) });
    else return null;
  } catch {
    return null;
  }
  if (data.length !== e.size || crc32(data) !== e.crc) return null;
  return data;
}

// ---------- Writing ----------

export interface OutEntry {
  entry: ZipEntry;
  /** Bytes as stored in the archive (already compressed when method is 8). */
  stored: Uint8Array | Blob;
  method: number;
  crc: number;
  compSize: number;
  size: number;
}

function u16(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff];
}
function u32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

export function measure(out: OutEntry[], comment: Uint8Array): number {
  let n = 22 + comment.length;
  for (const o of out) {
    n += 30 + o.entry.nameBytes.length + o.entry.localExtra.length + o.compSize;
    n += 46 + o.entry.nameBytes.length + o.entry.centralExtra.length + o.entry.comment.length;
  }
  return n;
}

/** Sizes go in the local header, so the output never needs data descriptors. */
export function writeZip(out: OutEntry[], comment: Uint8Array): Blob {
  if (out.length > MAX_ENTRIES || measure(out, comment) > MAX_ARCHIVE_BYTES) throw new CompressionError('too-large');
  const parts: (Uint8Array | Blob)[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const o of out) {
    const e = o.entry;
    const flags = e.flags & ~0x8;
    const local = new Uint8Array([
      ...u32(0x04034b50), ...u16(e.versionNeeded), ...u16(flags), ...u16(o.method),
      ...u16(e.dosTime), ...u16(e.dosDate), ...u32(o.crc), ...u32(o.compSize), ...u32(o.size),
      ...u16(e.nameBytes.length), ...u16(e.localExtra.length),
    ]);
    parts.push(local, e.nameBytes, e.localExtra, o.stored);
    central.push(
      new Uint8Array([
        ...u32(0x02014b50), ...u16(e.versionMadeBy), ...u16(e.versionNeeded), ...u16(flags), ...u16(o.method),
        ...u16(e.dosTime), ...u16(e.dosDate), ...u32(o.crc), ...u32(o.compSize), ...u32(o.size),
        ...u16(e.nameBytes.length), ...u16(e.centralExtra.length), ...u16(e.comment.length),
        ...u16(0), ...u16(e.internalAttr), ...u32(e.externalAttr), ...u32(offset),
      ]),
      e.nameBytes,
      e.centralExtra,
      e.comment,
    );
    offset += local.length + e.nameBytes.length + e.localExtra.length + o.compSize;
  }
  const cd = concat(central);
  const eocd = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(out.length), ...u16(out.length),
    ...u32(cd.length), ...u32(offset), ...u16(comment.length),
  ]);
  parts.push(cd, eocd, comment);
  return new Blob(parts as BlobPart[], { type: 'application/zip' });
}

/** Smallest of: stored, deflate level 9, or what the archive already had. */
function bestStorage(e: ZipEntry, data: Uint8Array, rawStored: Uint8Array | null): Omit<OutEntry, 'entry'> {
  const crc = e.crc;
  const deflated = deflateSync(data, { level: 9 });
  let best: Omit<OutEntry, 'entry'> = { stored: data, method: 0, crc, compSize: data.length, size: data.length };
  if (deflated.length < best.compSize) best = { stored: deflated, method: 8, crc, compSize: deflated.length, size: data.length };
  if (rawStored && rawStored.length <= best.compSize) best = { stored: rawStored, method: e.method, crc, compSize: rawStored.length, size: e.size };
  return best;
}

// ---------- Compress an existing ZIP ----------

export type MediaShrinker = (file: File, targetBytes: number) => Promise<File>;

export interface ZipOptions {
  targetBytes?: number;
  /** Also shrink images, videos and PDFs inside. */
  lossy?: boolean;
  shrinkMedia?: MediaShrinker;
  isMedia?: (name: string) => boolean;
  onProgress?: (fraction: number, attempt: number) => void;
  signal?: AbortSignal;
}

export interface ZipResult {
  blob: Blob;
  /** Media files left as they were because they could not be shrunk. */
  skipped: string[];
  changed: boolean;
}

export async function compressZip(input: Blob, opts: ZipOptions = {}): Promise<ZipResult> {
  const archive = await readZip(input);
  const target = opts.targetBytes;
  const out: OutEntry[] = [];
  const data = new Map<ZipEntry, Uint8Array>();

  // The lossless step takes the first 30% of the first pass's progress when media follow.
  const mediaLikely = !!(opts.lossy && opts.shrinkMedia && archive.entries.some((e) => opts.isMedia?.(e.name)));
  const stage1Share = mediaLikely ? 0.3 : 1;

  // Step 1, lossless: recompress each entry at deflate level 9 and keep whatever is smallest.
  let i = 0;
  for (const e of archive.entries) {
    if (opts.signal?.aborted) throw new CompressionError('cancelled');
    opts.onProgress?.((i++ / archive.entries.length) * stage1Share, 1);
    const raw = await bytesAt(input, e.dataOffset, e.compSize);
    const keepRaw: OutEntry = { entry: e, stored: raw, method: e.method, crc: e.crc, compSize: e.compSize, size: e.size };
    const contents = isDirectory(e) ? null : await extract(input, e);
    if (!contents) {
      out.push(keepRaw);
      continue;
    }
    data.set(e, contents);
    out.push({ entry: e, ...bestStorage(e, contents, raw) });
  }

  let size = measure(out, archive.comment);
  const skipped: string[] = [];

  // Step 2, lossy: shrink the media inside, always starting again from the original bytes.
  const media = out.filter((o) => data.has(o.entry) && opts.isMedia?.(o.entry.name));
  if (opts.lossy && opts.shrinkMedia && media.length > 0 && (target === undefined || size > target)) {
    const mediaBytes = media.reduce((n, o) => n + o.compSize, 0);
    const rest = size - mediaBytes;
    let factor = target === undefined ? 0.5 : (target * 0.97 - rest) / mediaBytes;
    if (factor <= 0.02) factor = 0.02;
    const originals = new Map(media.map((o) => [o, { ...o }] as const));
    let best: OutEntry[] = out.map((o) => ({ ...o }));
    let bestSize = size;
    for (let attempt = 1; attempt <= 3 && factor < 1; attempt++) {
      skipped.length = 0;
      let k = 0;
      for (const o of media) {
        if (opts.signal?.aborted) throw new CompressionError('cancelled');
        const part = k++ / media.length;
        opts.onProgress?.(attempt === 1 ? stage1Share + (1 - stage1Share) * part : part, attempt);
        const orig = originals.get(o)!;
        const contents = data.get(o.entry)!;
        const base = o.entry.name.split('/').pop() || o.entry.name;
        try {
          const small = await opts.shrinkMedia(new File([contents as Uint8Array<ArrayBuffer>], base), Math.max(1024, Math.floor(contents.length * factor)));
          const bytes = new Uint8Array(await small.arrayBuffer());
          if (bytes.length < orig.compSize) {
            Object.assign(o, { stored: bytes, method: 0, crc: crc32(bytes), compSize: bytes.length, size: bytes.length });
            continue;
          }
        } catch (err) {
          if ((err as { code?: string }).code === 'cancelled') throw err;
          skipped.push(o.entry.name);
        }
        Object.assign(o, orig);
      }
      const now = measure(out, archive.comment);
      if (now < bestSize) {
        bestSize = now;
        best = out.map((o) => ({ ...o }));
      }
      if (target === undefined || now <= target) break;
      factor *= Math.max(0.1, (target * 0.97 - rest) / Math.max(1, now - rest)) * 0.95;
    }
    out.splice(0, out.length, ...best);
    size = bestSize;
  }
  opts.onProgress?.(1, 1);

  if (size >= input.size) {
    if (target !== undefined && input.size > target) throw new CompressionError('not-reached', input.size);
    return { blob: input, skipped, changed: false };
  }
  if (target !== undefined && size > target) throw new CompressionError('not-reached', size);
  return { blob: writeZip(out, archive.comment), skipped, changed: true };
}

// ---------- Create a ZIP from loose files ----------

function dosDateTime(ms: number): { time: number; date: number } {
  const d = new Date(ms);
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Repeated names get " (2)", " (3)" before the extension. */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export async function createZip(files: File[], onProgress?: (fraction: number) => void): Promise<Blob> {
  if (files.length > MAX_ENTRIES) throw new CompressionError('too-large');
  const names = uniqueNames(files.map((f) => f.name));
  const out: OutEntry[] = [];
  for (let i = 0; i < files.length; i++) {
    onProgress?.(i / files.length);
    const f = files[i]!;
    const contents = new Uint8Array(await f.arrayBuffer());
    const nameBytes = new TextEncoder().encode(names[i]);
    const { time, date } = dosDateTime(f.lastModified || Date.now());
    const entry: ZipEntry = {
      name: names[i]!,
      nameBytes,
      versionMadeBy: (3 << 8) | 20, // Unix, so the permissions below are read.
      versionNeeded: 20,
      flags: 0x800, // Names are UTF-8.
      method: 0,
      dosTime: time,
      dosDate: date,
      crc: crc32(contents),
      compSize: contents.length,
      size: contents.length,
      centralExtra: new Uint8Array(0),
      localExtra: new Uint8Array(0),
      comment: new Uint8Array(0),
      internalAttr: 0,
      externalAttr: (0o100644 << 16) >>> 0,
      dataOffset: 0,
    };
    out.push({ entry, ...bestStorage(entry, contents, null) });
  }
  onProgress?.(1);
  return writeZip(out, new Uint8Array(0));
}
