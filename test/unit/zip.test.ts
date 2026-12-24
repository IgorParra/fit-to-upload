import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync, utimesSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { compressZip, crc32, createZip, readZip, uniqueNames } from '../../src/compress/zip';
import { CompressionError } from '../../src/compress/errors';

const dir = mkdtempSync(join(tmpdir(), 'ftu-zip-'));
const run = (cmd: string, args: string[], cwd = dir) => execFileSync(cmd, args, { cwd, encoding: 'utf8' });
const blobOf = (path: string) => new Blob([readFileSync(path)]);
const save = async (blob: Blob, name: string) => {
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(await blob.arrayBuffer()));
  return path;
};
const py = (code: string, ...args: string[]) => execFileSync('python3', ['-c', code, ...args], { encoding: 'utf8' });

const listing = (zipPath: string) =>
  JSON.parse(
    py(
      'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps([[i.filename,list(i.date_time),i.external_attr>>16,i.CRC] for i in z.infolist()]))',
      zipPath,
    ),
  ) as [string, number[], number, number][];

beforeAll(() => {
  mkdirSync(join(dir, 'src/docs'), { recursive: true });
  writeFileSync(join(dir, 'src/docs/report.txt'), 'Claim evidence report. '.repeat(4000));
  writeFileSync(join(dir, 'src/run.sh'), '#!/bin/sh\necho hello\n'.repeat(200));
  chmodSync(join(dir, 'src/run.sh'), 0o755);
  const when = new Date('2024-03-05T14:22:10');
  utimesSync(join(dir, 'src/docs/report.txt'), when, when);
  utimesSync(join(dir, 'src/run.sh'), when, when);
  // Stored (no compression) so recompressing helps, with an archive comment.
  run('zip', ['-q', '-0', '-r', 'stored.zip', 'docs', 'run.sh'], join(dir, 'src'));
  execFileSync('sh', ['-c', 'echo "archive comment" | zip -q -z stored.zip'], { cwd: join(dir, 'src') });
});

describe('crc32', () => {
  it('matches the standard check value and runs incrementally', () => {
    const data = new TextEncoder().encode('123456789');
    expect(crc32(data)).toBe(0xcbf43926);
    expect(crc32(data.subarray(4), crc32(data.subarray(0, 4)))).toBe(0xcbf43926);
  });
});

describe('compressZip, lossless', () => {
  it('shrinks and keeps contents, dates, permissions and the comment', async () => {
    const input = blobOf(join(dir, 'src/stored.zip'));
    const result = await compressZip(input);
    expect(result.changed).toBe(true);
    expect(result.blob.size).toBeLessThan(input.size);
    const out = await save(result.blob, 'out.zip');

    expect(run('unzip', ['-tq', out])).toContain('No errors');
    expect(listing(out)).toEqual(listing(join(dir, 'src/stored.zip')));
    expect(run('unzip', ['-z', out])).toContain('archive comment');

    const x = join(dir, 'x');
    run('unzip', ['-q', '-o', out, '-d', x]);
    expect(readFileSync(join(x, 'docs/report.txt'), 'utf8')).toBe(readFileSync(join(dir, 'src/docs/report.txt'), 'utf8'));
    // Extended timestamps survive, so the date doesn't shift with the time zone.
    expect(statSync(join(x, 'run.sh')).mtimeMs).toBe(statSync(join(dir, 'src/run.sh')).mtimeMs);
    expect(statSync(join(x, 'run.sh')).mode & 0o777).toBe(0o755);
  });

  it('returns an already optimized ZIP untouched', async () => {
    writeFileSync(join(dir, 'random.bin'), randomBytes(200_000));
    run('zip', ['-q', '-0', 'tight.zip', 'random.bin']); // Random data can't shrink.
    const input = blobOf(join(dir, 'tight.zip'));
    const result = await compressZip(input);
    expect(result.changed).toBe(false);
    expect(result.blob).toBe(input);
  });

  it('refuses password-protected ZIPs', async () => {
    run('zip', ['-q', '-P', 'secret', 'locked.zip', 'random.bin']);
    await expect(compressZip(blobOf(join(dir, 'locked.zip')))).rejects.toMatchObject({ code: 'zip-protected' });
  });

  it('refuses files that are not ZIPs', async () => {
    await expect(compressZip(new Blob([randomBytes(5000)]))).rejects.toBeInstanceOf(CompressionError);
  });

  it('keeps an entry with a bad CRC exactly as it was', async () => {
    const bytes = readFileSync(join(dir, 'src/stored.zip'));
    const archive = await readZip(new Blob([bytes]));
    const report = archive.entries.find((e) => e.name.endsWith('report.txt'))!;
    bytes[report.dataOffset + 10] ^= 0xff;
    const result = await compressZip(new Blob([bytes]));
    const out = await readZip(result.blob);
    const kept = out.entries.find((e) => e.name.endsWith('report.txt'))!;
    expect(kept.method).toBe(0);
    expect(kept.compSize).toBe(report.compSize);
    const keptBytes = new Uint8Array(await result.blob.slice(kept.dataOffset, kept.dataOffset + kept.compSize).arrayBuffer());
    expect(Buffer.from(keptBytes).equals(bytes.subarray(report.dataOffset, report.dataOffset + report.compSize))).toBe(true);
  });
});

describe('compressZip, with media', () => {
  it('shrinks media inside to reach the target, from the original bytes each pass', async () => {
    writeFileSync(join(dir, 'a.jpg'), randomBytes(2_000_000));
    writeFileSync(join(dir, 'b.jpg'), randomBytes(2_000_000));
    run('zip', ['-q', 'media.zip', 'a.jpg', 'b.jpg']);
    const seen: number[] = [];
    const result = await compressZip(blobOf(join(dir, 'media.zip')), {
      targetBytes: 2_500_000,
      lossy: true,
      isMedia: (n) => n.endsWith('.jpg'),
      shrinkMedia: async (file, target) => {
        seen.push(file.size);
        return new File([randomBytes(Math.min(file.size, target))], file.name);
      },
    });
    expect(result.blob.size).toBeLessThanOrEqual(2_500_000);
    expect(seen.every((s) => s === 2_000_000)).toBe(true);
    expect(result.skipped).toEqual([]);
  });

  it('reports media it could not shrink and fails when the target is out of reach', async () => {
    await expect(
      compressZip(blobOf(join(dir, 'media.zip')), {
        targetBytes: 1_000_000,
        lossy: true,
        isMedia: (n) => n.endsWith('.jpg'),
        shrinkMedia: async () => {
          throw new CompressionError('decode-failed');
        },
      }),
    ).rejects.toMatchObject({ code: 'not-reached' });
  });
});

describe('createZip', () => {
  it('names repeated files, keeps accents and sets dates and permissions', async () => {
    expect(uniqueNames(['Relatório.txt', 'relatório.txt', 'foto.jpg', 'foto.jpg'])).toEqual([
      'Relatório.txt',
      'relatório (2).txt',
      'foto.jpg',
      'foto (2).jpg',
    ]);
    const when = new Date('2025-07-01T09:30:00').getTime();
    const files = [
      new File(['texto '.repeat(1000)], 'Relatório.txt', { lastModified: when }),
      new File(['outro'], 'Relatório.txt', { lastModified: when }),
      new File([randomBytes(5000)], 'foto.jpg', { lastModified: when }),
    ];
    const out = await save(await createZip(files), 'new.zip');
    expect(run('unzip', ['-tq', out])).toContain('No errors');
    const list = listing(out);
    expect(list.map((e) => e[0])).toEqual(['Relatório.txt', 'Relatório (2).txt', 'foto.jpg']);
    expect(list.every((e) => e[2] === 0o100644)).toBe(true);
    expect(list[0]![1]).toEqual([2025, 7, 1, 9, 30, 0]);
  });
});
