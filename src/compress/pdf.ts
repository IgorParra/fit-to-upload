import {
  EncryptedPDFError,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  type PDFObject,
} from 'pdf-lib';
import { unzlibSync, zlibSync } from 'fflate';
import { CompressionError } from './errors';

export interface PdfOptions {
  targetBytes: number;
  /** Allow re-encoding images as JPEG. Without it, only lossless steps run. */
  lossy?: boolean;
  /** Return the smallest result instead of failing when the target is out of reach (used inside ZIPs). */
  closest?: boolean;
  onProgress?: (fraction: number, attempt: number) => void;
  signal?: AbortSignal;
}

const N = (name: string) => PDFName.of(name);
const MIN_IMAGE_BYTES = 8 * 1024;
const MAX_PIXELS = 120e6;
const MIN_LONG_SIDE = 700;

function num(dict: PDFDict, key: string): number | undefined {
  const v = dict.lookup(N(key));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

function nameOf(obj: PDFObject | undefined): string | undefined {
  return obj instanceof PDFName ? obj.decodeText() : undefined;
}

/** A single filter, as a name. Arrays with one entry count; anything longer does not. */
function singleFilter(dict: PDFDict): string | null | undefined {
  const f = dict.lookup(N('Filter'));
  if (f === undefined) return null;
  if (f instanceof PDFName) return f.decodeText();
  if (f instanceof PDFArray && f.size() === 1) return nameOf(f.lookup(0));
  return undefined;
}

// ---------- Refusals ----------

function hasByteRange(obj: PDFObject | undefined, depth = 0): boolean {
  if (!obj || depth > 4) return false;
  const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
  if (dict) {
    if (dict.has(N('ByteRange'))) return true;
    for (const [, v] of dict.entries()) if (!(v instanceof PDFRef) && hasByteRange(v, depth + 1)) return true;
  } else if (obj instanceof PDFArray) {
    for (const v of obj.asArray()) if (!(v instanceof PDFRef) && hasByteRange(v, depth + 1)) return true;
  }
  return false;
}

// ---------- Orphans: objects nothing points to ----------

function removeOrphans(doc: PDFDocument): void {
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  for (const v of Object.values(ctx.trailerInfo)) if (v) stack.push(v);
  while (stack.length) {
    const obj = stack.pop()!;
    if (obj instanceof PDFRef) {
      const key = obj.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const target = ctx.lookup(obj);
      if (target) stack.push(target);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    } else if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) stack.push(v);
    } else if (obj instanceof PDFArray) {
      for (const v of obj.asArray()) stack.push(v);
    }
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
}

// ---------- Step 1: lossless ----------

function redeflate(doc: PDFDocument): void {
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const type = nameOf(obj.dict.lookup(N('Type')));
    if (type === 'XRef' || type === 'ObjStm' || type === 'Metadata') continue;
    const filter = singleFilter(obj.dict);
    let raw: Uint8Array;
    try {
      if (filter === null) raw = obj.contents;
      else if (filter === 'FlateDecode') raw = unzlibSync(obj.contents);
      else continue;
    } catch {
      continue;
    }
    const packed = zlibSync(raw, { level: 9 });
    if (packed.length >= obj.contents.length) continue;
    const dict = obj.dict.clone(doc.context);
    dict.set(N('Filter'), N('FlateDecode'));
    if (filter === null) dict.delete(N('DecodeParms'));
    doc.context.assign(ref, PDFRawStream.of(dict, packed));
  }
}

// ---------- Step 2: images to JPEG ----------

interface ImageRef {
  ref: PDFRef;
  stream: PDFRawStream;
  width: number;
  height: number;
  components: 1 | 3;
  filter: 'DCTDecode' | 'FlateDecode';
}

function components(doc: PDFDocument, cs: PDFObject | undefined): 1 | 3 | null {
  const resolved = cs instanceof PDFRef ? doc.context.lookup(cs) : cs;
  const name = nameOf(resolved);
  if (name === 'DeviceGray' || name === 'CalGray') return 1;
  if (name === 'DeviceRGB' || name === 'CalRGB') return 3;
  if (resolved instanceof PDFArray && resolved.size() >= 1) {
    const kind = nameOf(resolved.lookup(0));
    if (kind === 'CalGray') return 1;
    if (kind === 'CalRGB') return 3;
    if (kind === 'ICCBased') {
      const profile = resolved.lookup(1);
      const n = profile instanceof PDFStream ? num(profile.dict, 'N') : undefined;
      if (n === 1) return 1;
      if (n === 3) return 3;
    }
  }
  return null;
}

function eligibleImages(doc: PDFDocument): ImageRef[] {
  const objects = doc.context.enumerateIndirectObjects();
  const masks = new Set<string>();
  for (const [, obj] of objects) {
    if (!(obj instanceof PDFStream)) continue;
    for (const key of ['SMask', 'Mask']) {
      const v = obj.dict.get(N(key));
      if (v instanceof PDFRef) masks.add(v.toString());
    }
  }
  const out: ImageRef[] = [];
  for (const [ref, obj] of objects) {
    if (!(obj instanceof PDFRawStream) || masks.has(ref.toString())) continue;
    const d = obj.dict;
    if (nameOf(d.lookup(N('Subtype'))) !== 'Image') continue;
    if (d.has(N('Decode')) || d.lookup(N('ImageMask'))?.toString() === 'true') continue;
    if (d.lookup(N('Mask')) instanceof PDFArray) continue;
    const smask = d.lookup(N('SMask'));
    if (smask instanceof PDFStream && smask.dict.has(N('Matte'))) continue;
    if ((num(d, 'BitsPerComponent') ?? 8) !== 8) continue;
    const filter = singleFilter(d);
    if (filter !== 'DCTDecode' && filter !== 'FlateDecode') continue;
    const comps = components(doc, d.get(N('ColorSpace')));
    if (comps === null) continue;
    const width = num(d, 'Width') ?? 0;
    const height = num(d, 'Height') ?? 0;
    if (!width || !height || width * height > MAX_PIXELS || obj.contents.length < MIN_IMAGE_BYTES) continue;
    out.push({ ref, stream: obj, width, height, components: comps, filter });
  }
  return out;
}

/** PDF viewers ignore EXIF orientation, so drop APP1 before the browser decodes the JPEG. */
function stripExif(jpeg: Uint8Array): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const parts: Uint8Array[] = [jpeg.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= jpeg.length && jpeg[i] === 0xff) {
    const marker = jpeg[i + 1]!;
    if (marker === 0xda) break; // Start of scan: the rest is image data.
    const len = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
    if (marker !== 0xe1) parts.push(jpeg.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  parts.push(jpeg.subarray(i));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Undoes PNG predictors (Predictor >= 10) row by row. */
function unpredict(data: Uint8Array, columns: number, colors: number, rows: number): Uint8Array {
  const bpp = colors;
  const stride = columns * colors;
  const out = new Uint8Array(stride * rows);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (stride + 1)]!;
    const src = data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp]! : 0;
      const b = prev[x]!;
      const c = x >= bpp ? prev[x - bpp]! : 0;
      let v = src[x]!;
      if (type === 1) v += a;
      else if (type === 2) v += b;
      else if (type === 3) v += (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[x] = v & 0xff;
    }
  }
  return out;
}

async function decode(img: ImageRef): Promise<ImageBitmap | null> {
  try {
    if (img.filter === 'DCTDecode') {
      const blob = new Blob([stripExif(img.stream.contents) as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
      return await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    }
    let raw: Uint8Array = unzlibSync(img.stream.contents);
    const parms = img.stream.dict.lookup(N('DecodeParms'));
    const predictor = parms instanceof PDFDict ? (num(parms, 'Predictor') ?? 1) : 1;
    if (predictor === 2) return null;
    if (predictor >= 10) raw = unpredict(raw, img.width, img.components, img.height);
    const pixels = img.width * img.height;
    if (raw.length < pixels * img.components) return null;
    const rgba = new Uint8ClampedArray(pixels * 4);
    for (let i = 0; i < pixels; i++) {
      const s = i * img.components;
      rgba[i * 4] = raw[s]!;
      rgba[i * 4 + 1] = img.components === 3 ? raw[s + 1]! : raw[s]!;
      rgba[i * 4 + 2] = img.components === 3 ? raw[s + 2]! : raw[s]!;
      rgba[i * 4 + 3] = 255;
    }
    return await createImageBitmap(new ImageData(rgba, img.width, img.height), { colorSpaceConversion: 'none' });
  } catch {
    return null;
  }
}

/** Best JPEG under the budget, shrinking by 0.8 per step but keeping text in scans legible. */
async function fitJpeg(bitmap: ImageBitmap, budget: number): Promise<Blob> {
  const longSide = Math.max(bitmap.width, bitmap.height);
  let scale = 1;
  let smallest: Blob | null = null;
  for (;;) {
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    const floor = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.45 });
    if (floor.size <= budget) {
      let lo = 0.45;
      let hi = 0.92;
      let best = floor;
      for (let i = 0; i < 5; i++) {
        const q = (lo + hi) / 2;
        const b = await canvas.convertToBlob({ type: 'image/jpeg', quality: q });
        if (b.size <= budget) {
          best = b;
          lo = q;
        } else hi = q;
      }
      return best;
    }
    smallest = floor;
    const next = scale * 0.8;
    if (longSide * next < Math.min(MIN_LONG_SIDE, longSide)) return smallest;
    scale = next;
  }
}

async function readSize(blob: Blob): Promise<{ w: number; h: number }> {
  const bmp = await createImageBitmap(blob);
  const size = { w: bmp.width, h: bmp.height };
  bmp.close();
  return size;
}

// ---------- Main ----------

/**
 * Shrinks a PDF by re-encoding the images inside. Text, links and forms are left as they are.
 * Encrypted and digitally signed PDFs are refused: changing them would break the signature.
 */
export async function compressPdf(file: File, opts: PdfOptions): Promise<File> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    // Encrypted object streams can fail to parse before pdf-lib reports the encryption,
    // so look for the /Encrypt entry in the trailer or cross-reference stream as well.
    if (err instanceof EncryptedPDFError || /\/Encrypt\s+\d+\s+\d+\s+R/.test(new TextDecoder('latin1').decode(bytes.subarray(-262144))))
      throw new CompressionError('pdf-protected');
    throw new CompressionError('decode-failed');
  }
  const pages = doc.getPageCount();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (hasByteRange(obj)) throw new CompressionError('pdf-signed');
  }

  removeOrphans(doc);
  redeflate(doc);
  const save = async () => doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  let best = await save();
  const target = opts.targetBytes;
  const done = (out: Uint8Array) => new File([out as Uint8Array<ArrayBuffer>], file.name, { type: 'application/pdf', lastModified: Date.now() });

  if (best.length > target && opts.lossy !== false) {
    const images = eligibleImages(doc);
    const originals = new Map(images.map((img) => [img.ref.toString(), img.stream] as const));
    const decoded = new Map<string, ImageBitmap | null>();
    const imageBytes = images.reduce((n, img) => n + img.stream.contents.length, 0);
    const rest = best.length - imageBytes;
    let factor = imageBytes > 0 ? (target * 0.97 - rest) / imageBytes : 0;
    if (factor <= 0.01) factor = 0.01;

    for (let attempt = 1; attempt <= 4 && images.length > 0; attempt++) {
      let i = 0;
      for (const img of images) {
        if (opts.signal?.aborted) throw new CompressionError('cancelled');
        opts.onProgress?.(i++ / images.length, attempt);
        const key = img.ref.toString();
        const original = originals.get(key)!;
        if (!decoded.has(key)) decoded.set(key, await decode(img));
        const bitmap = decoded.get(key);
        doc.context.assign(img.ref, original);
        if (!bitmap) continue;
        const jpeg = await fitJpeg(bitmap, Math.max(2048, original.contents.length * factor));
        if (jpeg.size >= original.contents.length) continue;
        const { w, h } = await readSize(jpeg);
        const dict = original.dict.clone(doc.context);
        dict.set(N('Filter'), N('DCTDecode'));
        dict.delete(N('DecodeParms'));
        dict.set(N('Width'), PDFNumber.of(w));
        dict.set(N('Height'), PDFNumber.of(h));
        dict.set(N('ColorSpace'), N('DeviceRGB'));
        dict.set(N('BitsPerComponent'), PDFNumber.of(8));
        doc.context.assign(img.ref, PDFRawStream.of(dict, new Uint8Array(await jpeg.arrayBuffer())));
      }
      const out = await save();
      if (out.length < best.length) best = out;
      if (out.length <= target) break;
      const usable = target * 0.97 - rest;
      factor *= Math.max(0.05, usable / Math.max(1, out.length - rest)) * 0.95;
    }
    for (const bmp of decoded.values()) bmp?.close();
  }
  opts.onProgress?.(1, 1);

  const check = await PDFDocument.load(best, { updateMetadata: false }).catch(() => null);
  if (!check || check.getPageCount() !== pages) throw new CompressionError('decode-failed');
  if (best.length >= file.size) {
    if (file.size <= target || opts.closest) return file;
    throw new CompressionError('not-reached', file.size);
  }
  if (best.length > target && !opts.closest) throw new CompressionError('not-reached', best.length);
  return done(best);
}
