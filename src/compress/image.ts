import { CompressionError, replaceExtension } from './errors';

export interface ImageOptions {
  targetBytes: number;
  /** Value of the input's accept attribute, used to pick an output format the field takes. */
  accept?: string;
  /** Keep the source format (used inside ZIPs, where the name must not change). */
  keepFormat?: boolean;
  signal?: AbortSignal;
}

type ImageType = 'image/jpeg' | 'image/webp' | 'image/png';
const EXT: Record<ImageType, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

function acceptedTypes(accept: string | undefined): Set<string> | null {
  if (!accept || !accept.trim()) return null;
  const out = new Set<string>();
  for (const raw of accept.split(',')) {
    const a = raw.trim().toLowerCase();
    if (a === 'image/*' || a === '*/*') return null;
    if (a === '.jpg' || a === '.jpeg' || a === 'image/jpeg' || a === 'image/jpg') out.add('image/jpeg');
    else if (a === '.png' || a === 'image/png') out.add('image/png');
    else if (a === '.webp' || a === 'image/webp') out.add('image/webp');
  }
  return out;
}

/**
 * Lossy formats shrink far better. A transparent image goes to WebP, which keeps the
 * transparency; PNG stays PNG only when the field takes nothing else.
 */
export function pickImageType(sourceType: string, accept?: string, transparent = false): ImageType {
  const allowed = acceptedTypes(accept);
  const ok = (t: ImageType) => allowed === null || allowed.has(t);
  if ((sourceType === 'image/webp' || transparent) && ok('image/webp')) return 'image/webp';
  if (transparent && ok('image/png')) return 'image/png';
  if (ok('image/jpeg')) return 'image/jpeg';
  if (ok('image/webp')) return 'image/webp';
  return 'image/png';
}

function sameType(type: string, name: string): ImageType {
  if (type === 'image/png' || /\.png$/i.test(name)) return 'image/png';
  if (type === 'image/webp' || /\.webp$/i.test(name)) return 'image/webp';
  return 'image/jpeg';
}

/** Animated PNG (acTL chunk) and animated WebP (ANIM chunk) would lose their animation. */
async function isAnimated(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const text = new TextDecoder('latin1').decode(head);
  return text.startsWith('\x89PNG') ? text.includes('acTL') : text.startsWith('RIFF') && text.includes('ANIM');
}

function hasTransparency(bitmap: ImageBitmap): boolean {
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return true;
  return false;
}

function draw(bitmap: ImageBitmap, scale: number, type: ImageType): OffscreenCanvas {
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new CompressionError('decode-failed');
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  return canvas;
}

/**
 * Re-encodes through a canvas, which drops EXIF data such as GPS location.
 * Tries the best quality that fits, then smaller dimensions if quality alone is not enough.
 */
export async function compressImage(file: File, opts: ImageOptions): Promise<File> {
  if (await isAnimated(file)) throw new CompressionError('unsupported');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new CompressionError('decode-failed');
  }
  const source = sameType(file.type, file.name);
  const type = opts.keepFormat
    ? source
    : pickImageType(source, opts.accept, source !== 'image/jpeg' && hasTransparency(bitmap));
  const target = opts.targetBytes;
  const done = (blob: Blob) => new File([blob], replaceExtension(file.name, EXT[type]), { type, lastModified: Date.now() });

  try {
    let scale = 1;
    let smallest = Infinity;
    for (let round = 0; round < 10; round++) {
      if (opts.signal?.aborted) throw new CompressionError('cancelled');
      const canvas = draw(bitmap, scale, type);
      if (type === 'image/png') {
        const blob = await canvas.convertToBlob({ type });
        if (blob.size <= target) return done(blob);
        smallest = Math.min(smallest, blob.size);
        scale *= Math.sqrt(target / blob.size) * 0.95;
        continue;
      }
      const top = await canvas.convertToBlob({ type, quality: 0.92 });
      if (top.size <= target) return done(top);
      let lo = 0.4;
      let hi = 0.92;
      let best: Blob | null = null;
      for (let i = 0; i < 6; i++) {
        const q = (lo + hi) / 2;
        const blob = await canvas.convertToBlob({ type, quality: q });
        if (blob.size <= target) {
          best = blob;
          lo = q;
        } else {
          hi = q;
        }
      }
      if (best) return done(best);
      const floor = await canvas.convertToBlob({ type, quality: 0.4 });
      if (floor.size <= target) return done(floor);
      smallest = Math.min(smallest, floor.size);
      scale *= Math.sqrt(target / floor.size) * 0.95;
      if (scale * Math.max(bitmap.width, bitmap.height) < 64) break;
    }
    throw new CompressionError('not-reached', smallest);
  } finally {
    bitmap.close();
  }
}
