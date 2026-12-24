import { kindOf } from '../shared/limits';
import { CompressionError } from './errors';
import { compressImage } from './image';
import { compressPdf } from './pdf';
import { compressVideo } from './video';
import { compressZip, createZip, readZip, type ZipArchive } from './zip';

export { CompressionError } from './errors';
export { probeVideo } from './video';
export { readZip, isDirectory } from './zip';
export type { ZipArchive };

export interface CompressOptions {
  targetBytes: number;
  accept?: string;
  trim?: { start: number; end: number };
  /** PDF and ZIP: allow lossy steps (JPEG for PDF images, shrinking media inside ZIPs). Default true. */
  lossy?: boolean;
  onProgress?: (fraction: number, attempt: number) => void;
  /** ZIP: media inside that had to stay as they were. */
  onSkipped?: (names: string[]) => void;
  signal?: AbortSignal;
}

export function canCompress(file: File): boolean {
  return kindOf(file.type, file.name) !== 'other';
}

/** Media inside a ZIP that can be shrunk without changing its name or format. */
const INNER_MEDIA = /\.(jpe?g|png|webp|pdf|mp4|m4v|mov)$/i;

async function shrinkInside(file: File, targetBytes: number, signal?: AbortSignal): Promise<File> {
  switch (kindOf('', file.name)) {
    case 'image':
      return compressImage(file, { targetBytes, keepFormat: true, signal });
    case 'pdf':
      return compressPdf(file, { targetBytes, lossy: true, closest: true, signal });
    case 'video':
      return compressVideo(file, { targetBytes, signal });
    default:
      throw new CompressionError('unsupported');
  }
}

async function zipFile(input: Blob, name: string, opts: CompressOptions, target: number | undefined): Promise<File> {
  const result = await compressZip(input, {
    targetBytes: target,
    lossy: opts.lossy ?? true,
    shrinkMedia: (f, t) => shrinkInside(f, t, opts.signal),
    isMedia: (n) => INNER_MEDIA.test(n),
    onProgress: opts.onProgress,
    signal: opts.signal,
  });
  opts.onSkipped?.(result.skipped);
  if (!result.changed && input instanceof File) return input;
  return new File([result.blob], name, { type: 'application/zip', lastModified: Date.now() });
}

export async function compressFile(file: File, opts: CompressOptions): Promise<File> {
  switch (kindOf(file.type, file.name)) {
    case 'video':
      return compressVideo(file, opts);
    case 'image': {
      opts.onProgress?.(0, 1);
      const out = await compressImage(file, opts);
      opts.onProgress?.(1, 1);
      return out;
    }
    case 'pdf':
      return compressPdf(file, { ...opts, lossy: opts.lossy ?? true });
    case 'zip':
      return zipFile(file, file.name, opts, opts.targetBytes);
    default:
      throw new CompressionError('unsupported');
  }
}

/** Packs loose files into a new ZIP, then shrinks it if there is a target or lossy is on. */
export async function makeZip(
  files: File[],
  name: string,
  opts: Omit<CompressOptions, 'targetBytes'> & { targetBytes?: number },
): Promise<File> {
  const packed = await createZip(files, (p) => opts.onProgress?.(p, 1));
  const file = new File([packed], name, { type: 'application/zip', lastModified: Date.now() });
  if (opts.targetBytes === undefined && !opts.lossy) return file;
  if (opts.targetBytes !== undefined && file.size <= opts.targetBytes && !opts.lossy) return file;
  return zipFile(file, name, opts as CompressOptions, opts.targetBytes);
}

export async function listZip(file: File): Promise<ZipArchive> {
  return readZip(file);
}
