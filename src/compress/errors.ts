export type CompressionErrorCode =
  | 'unsupported'
  | 'too-small'
  | 'not-reached'
  | 'decode-failed'
  | 'cancelled'
  | 'pdf-protected'
  | 'pdf-signed'
  | 'zip-protected'
  | 'zip64'
  | 'too-large';

export class CompressionError extends Error {
  constructor(
    readonly code: CompressionErrorCode,
    /** For 'too-small': the smallest target that can work. For 'not-reached': the smallest size produced. */
    readonly bytes?: number,
  ) {
    super(code);
  }
}

export function replaceExtension(name: string, ext: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return `${base}.${ext}`;
}
