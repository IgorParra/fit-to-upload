// Pure sizing math for video encodes. Kept apart from the encoder so it can be unit tested.

export interface VideoSource {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export interface VideoPlan {
  width: number;
  height: number;
  frameRate: number | undefined;
  videoBitrate: number;
  audioBitrate: number;
}

export class TargetTooSmallError extends Error {
  constructor(readonly minBytes: number) {
    super('Target size is too small for this video');
  }
}

const SHORT_SIDES = [2160, 1440, 1080, 720, 540, 480, 360, 240];
const MIN_VIDEO_BITRATE = 60_000;
// Bits per pixel per frame that H.264 needs to look acceptable at a given size.
const MIN_BPP = 0.06;
const MUX_OVERHEAD_BYTES = 24_000;

function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

/** Total bitrate (bits/s) that fits the target, after container overhead. */
export function bitrateBudget(targetBytes: number, durationSec: number): number {
  const usable = targetBytes * 0.97 - MUX_OVERHEAD_BYTES;
  return Math.floor((usable * 8) / Math.max(durationSec, 0.1));
}

export function audioBitrateFor(totalBitrate: number): number {
  if (totalBitrate < 180_000) return 32_000;
  return Math.min(128_000, Math.max(48_000, Math.round((totalBitrate * 0.1) / 8000) * 8000));
}

/**
 * Chooses bitrates and output size so the file lands under `targetBytes`.
 * Resolution drops only as far as the bitrate requires; it never goes up.
 */
export function planVideo(src: VideoSource, targetBytes: number, videoBitrateScale = 1): VideoPlan {
  const total = bitrateBudget(targetBytes, src.durationSec);
  const audioBitrate = src.hasAudio ? audioBitrateFor(total) : 0;
  const videoBitrate = Math.floor((total - audioBitrate) * videoBitrateScale);
  if (videoBitrate < MIN_VIDEO_BITRATE) {
    const minBytes = Math.ceil((((MIN_VIDEO_BITRATE + audioBitrate) * src.durationSec) / 8 + MUX_OVERHEAD_BYTES) / 0.97);
    throw new TargetTooSmallError(minBytes);
  }

  const frameRate = src.fps > 31 ? 30 : undefined;
  const fps = Math.min(src.fps || 30, 30);
  const shortSide = Math.min(src.width, src.height);
  const landscape = src.width >= src.height;
  const ratio = Math.max(src.width, src.height) / Math.max(shortSide, 1);

  const candidates = SHORT_SIDES.filter((s) => s < shortSide);
  candidates.unshift(shortSide);
  let chosen = candidates[candidates.length - 1]!;
  for (const s of candidates) {
    const pixels = s * s * ratio;
    if (videoBitrate / (pixels * fps) >= MIN_BPP) {
      chosen = s;
      break;
    }
  }

  const longSide = chosen * ratio;
  return {
    width: even(landscape ? longSide : chosen),
    height: even(landscape ? chosen : longSide),
    frameRate,
    videoBitrate,
    audioBitrate,
  };
}
