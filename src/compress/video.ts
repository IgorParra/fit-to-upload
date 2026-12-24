import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  canEncodeAudio,
  canEncodeVideo,
  getFirstEncodableAudioCodec,
  type AudioCodec,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { planVideo, TargetTooSmallError, type VideoPlan, type VideoSource } from '../shared/plan';
import { CompressionError, replaceExtension } from './errors';

export interface VideoOptions {
  targetBytes: number;
  trim?: { start: number; end: number };
  onProgress?: (fraction: number, attempt: number) => void;
  signal?: AbortSignal;
}

export async function probeVideo(file: Blob): Promise<VideoSource> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || !(await video.canDecode())) throw new CompressionError('decode-failed');
    const audio = await input.getPrimaryAudioTrack();
    const stats = await video.computePacketStats(120);
    return {
      durationSec: await input.computeDuration(),
      width: video.displayWidth,
      height: video.displayHeight,
      fps: stats.averagePacketRate,
      hasAudio: audio !== null && (await audio.canDecode()),
    };
  } catch (err) {
    if (err instanceof CompressionError) throw err;
    throw new CompressionError('decode-failed');
  } finally {
    input.dispose();
  }
}

async function encodeOnce(
  file: Blob,
  plan: VideoPlan,
  trim: { start: number; end: number },
  audioCodec: AudioCodec | null,
  onProgress: (p: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  try {
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: {
        codec: 'avc',
        width: plan.width,
        height: plan.height,
        fit: 'contain',
        frameRate: plan.frameRate,
        quality: new Quality({ bitrate: plan.videoBitrate, bitrateMode: 'constant' }),
        allowTransformationMetadata: false,
        forceTranscode: true,
      },
      audio: audioCodec
        ? {
            codec: audioCodec,
            quality: new Quality({ bitrate: plan.audioBitrate }),
            numberOfChannels: plan.audioBitrate < 64_000 ? 1 : undefined,
            forceTranscode: true,
          }
        : { discard: true },
      trim,
      // Write no metadata tags: drops title, location and any other tags from the source.
      tags: {},
      showWarnings: false,
    });
    if (!conversion.isValid) throw new CompressionError('decode-failed');
    conversion.onProgress = (p) => onProgress(p);
    const abort = () => void conversion.cancel();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await conversion.execute();
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    if (signal?.aborted) throw new CompressionError('cancelled');
    if (!target.buffer) throw new CompressionError('decode-failed');
    return target.buffer;
  } catch (err) {
    if (signal?.aborted) throw new CompressionError('cancelled');
    throw err;
  } finally {
    input.dispose();
  }
}

let nativeAac: boolean | null = null;

/**
 * AAC plays everywhere, so it comes first. Chrome on Linux has no AAC encoder, so the WASM
 * encoder from @mediabunny/aac-encoder fills in. It runs in a worker; if the page's CSP blocks
 * that worker, the caller falls back to Opus.
 */
async function audioCodecFor(): Promise<{ codec: AudioCodec | null; custom: boolean }> {
  if (nativeAac === null) {
    nativeAac = await canEncodeAudio('aac');
    if (!nativeAac) registerAacEncoder();
  }
  if (nativeAac) return { codec: 'aac', custom: false };
  return { codec: 'aac', custom: true };
}

/**
 * Re-encodes the video (H.264 in MP4) so it lands under `targetBytes`. Every call re-encodes,
 * including trims, so nothing from before the trim start survives in the file.
 */
export async function compressVideo(file: File, opts: VideoOptions): Promise<File> {
  const info = await probeVideo(file);
  if (!(await canEncodeVideo('avc'))) throw new CompressionError('unsupported');
  let audioCodec: AudioCodec | null = null;
  let customAac = false;
  if (info.hasAudio) {
    const pick = await audioCodecFor();
    audioCodec = pick.codec;
    customAac = pick.custom;
  }

  const start = Math.max(0, opts.trim?.start ?? 0);
  const end = Math.min(info.durationSec, opts.trim?.end ?? info.durationSec);
  const src: VideoSource = { ...info, durationSec: Math.max(0.1, end - start), hasAudio: audioCodec !== null };

  let scale = 1;
  let smallest = Infinity;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let plan: VideoPlan;
    try {
      plan = planVideo(src, opts.targetBytes, scale);
    } catch (err) {
      if (err instanceof TargetTooSmallError) throw new CompressionError('too-small', err.minBytes);
      throw err;
    }
    let buf: ArrayBuffer;
    try {
      buf = await encodeOnce(file, plan, { start, end }, audioCodec, (p) => opts.onProgress?.(p, attempt), opts.signal);
    } catch (err) {
      if (!customAac || opts.signal?.aborted) throw err;
      // The WASM AAC encoder could not start here (usually a strict page CSP). Use Opus instead.
      customAac = false;
      audioCodec = await getFirstEncodableAudioCodec(['opus']);
      buf = await encodeOnce(file, plan, { start, end }, audioCodec, (p) => opts.onProgress?.(p, attempt), opts.signal);
    }
    if (buf.byteLength <= opts.targetBytes) {
      return new File([buf], replaceExtension(file.name, 'mp4'), { type: 'video/mp4', lastModified: Date.now() });
    }
    smallest = Math.min(smallest, buf.byteLength);
    scale *= (opts.targetBytes / buf.byteLength) * 0.95;
  }
  throw new CompressionError('not-reached', smallest);
}
