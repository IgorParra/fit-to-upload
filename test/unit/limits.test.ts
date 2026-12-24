import { describe, expect, it } from 'vitest';
import { findLimit, findLimits, kindOf, looksLikeSizeError, safeTarget, suggestLimit } from '../../src/shared/limits';

const MB = 1e6;
const MiB = 1024 ** 2;

describe('findLimit', () => {
  it.each([
    ['Max file size: 5 MB', 5 * MB],
    ['Maximum 10MB', 10 * MB],
    ['Up to 25 MB per file', 25 * MB],
    ['Files must be no larger than 2.5 MB', 2.5 * MB],
    ['(8 MB max)', 8 * MB],
    ['File size limit is 2 GB', 2 * 1e9],
    ['Max. 500 KB', 500 * 1e3],
    ['Tamanho máximo: 15 MB', 15 * MB],
    ['Tamanho máximo do arquivo de 20 MB', 20 * MB],
    ['Envie arquivos de até 10 MB', 10 * MB],
    ['O arquivo não pode exceder 3,5 MB', 3.5 * MB],
    ['Limite de 100 megas', 100 * MB],
    ['máx. 4 MiB', 4 * MiB],
  ])('reads %j', (text, bytes) => {
    expect(findLimit(text)).toBe(bytes);
  });

  it('reads "até" with its accent', () => {
    expect(findLimit('Vídeos com até 500 MB')).toBe(500 * MB);
  });

  it('does not take the file size in "84MiB). Max" for the limit', () => {
    expect(findLimit('File is too big (84MiB). Max filesize: 10MiB.')).toBe(10 * MiB);
  });

  it('ignores numbers without a size unit', () => {
    expect(findLimit('Upload up to 10 files')).toBeNull();
    expect(findLimit('Máximo de 3 arquivos')).toBeNull();
  });

  it('ignores "ate" inside other words', () => {
    expect(findLimit('Update 5 MB of data')).toBeNull();
  });

  it('picks the limit for the file kind when the text has one per kind', () => {
    const text = 'Images up to 5 MB. Videos up to 100 MB.';
    expect(findLimit(text, 'video')).toBe(100 * MB);
    expect(findLimit(text, 'image')).toBe(5 * MB);
    expect(findLimit(text)).toBe(5 * MB);
  });

  it('returns every match in order', () => {
    expect(findLimits('max 2 MB, then up to 4 MB').map((m) => m.bytes)).toEqual([2 * MB, 4 * MB]);
  });
});

describe('looksLikeSizeError', () => {
  it.each([
    'File too large',
    'Arquivo muito grande. O limite é 3 MB.',
    'O vídeo excede o tamanho máximo permitido',
    'Request Entity Too Large',
    'This file exceeds the maximum upload size',
  ])('flags %j', (text) => {
    expect(looksLikeSizeError(text)).toBe(true);
  });

  it.each(['Upload complete', 'Choose a file', 'Enviado com sucesso', ''])('ignores %j', (text) => {
    expect(looksLikeSizeError(text)).toBe(false);
  });

  it('ignores long blocks of page text', () => {
    expect(looksLikeSizeError('too large '.repeat(100))).toBe(false);
  });
});

describe('helpers', () => {
  it('suggests the largest common limit below the file', () => {
    expect(suggestLimit(36 * MB)).toBe(30 * MB);
    expect(suggestLimit(600 * MB)).toBe(500 * MB);
  });

  it('aims 3% under the limit', () => {
    expect(safeTarget(10 * MB)).toBe(9.7 * MB);
  });

  it('tells videos and images apart', () => {
    expect(kindOf('video/quicktime')).toBe('video');
    expect(kindOf('', 'clip.MOV')).toBe('video');
    expect(kindOf('image/png')).toBe('image');
    expect(kindOf('image/gif')).toBe('other');
    expect(kindOf('application/pdf')).toBe('pdf');
    expect(kindOf('application/x-zip-compressed', 'fotos.zip')).toBe('zip');
    expect(kindOf('application/msword', 'laudo.doc')).toBe('other');
  });
});
