import { describe, expect, it } from 'vitest';
import { bitrateBudget, planVideo, TargetTooSmallError } from '../../src/shared/plan';

const MB = 1e6;
const phone = { durationSec: 20, width: 1920, height: 1080, fps: 30, hasAudio: true };

describe('planVideo', () => {
  it('keeps the estimated size under the target', () => {
    const plan = planVideo(phone, 5 * MB);
    const bytes = ((plan.videoBitrate + plan.audioBitrate) * phone.durationSec) / 8;
    expect(bytes).toBeLessThan(5 * MB);
  });

  it('lowers the resolution only as far as the bitrate needs', () => {
    expect(planVideo(phone, 40 * MB).height).toBe(1080);
    expect(planVideo(phone, 5 * MB).height).toBeLessThan(1080);
    expect(planVideo(phone, 5 * MB).height).toBeGreaterThanOrEqual(360);
  });

  it('never upscales', () => {
    const small = { ...phone, width: 640, height: 360 };
    const plan = planVideo(small, 200 * MB);
    expect(plan.width).toBe(640);
    expect(plan.height).toBe(360);
  });

  it('keeps portrait videos in portrait', () => {
    const plan = planVideo({ ...phone, width: 1080, height: 1920 }, 5 * MB);
    expect(plan.height).toBeGreaterThan(plan.width);
  });

  it('caps the frame rate at 30', () => {
    expect(planVideo({ ...phone, fps: 60 }, 5 * MB).frameRate).toBe(30);
    expect(planVideo(phone, 5 * MB).frameRate).toBeUndefined();
  });

  it('gives no bits to audio when there is none', () => {
    expect(planVideo({ ...phone, hasAudio: false }, 5 * MB).audioBitrate).toBe(0);
  });

  it('refuses targets that cannot hold the video, and says the minimum', () => {
    const long = { ...phone, durationSec: 600 };
    expect(() => planVideo(long, 1 * MB)).toThrow(TargetTooSmallError);
    try {
      planVideo(long, 1 * MB);
    } catch (err) {
      const min = (err as TargetTooSmallError).minBytes;
      expect(() => planVideo(long, min + 1000)).not.toThrow();
    }
  });

  it('budgets for container overhead', () => {
    expect(bitrateBudget(5 * MB, 20)).toBeLessThan((5 * MB * 8) / 20);
  });
});
