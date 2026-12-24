import { formatBytes, t } from './i18n';
import type { MediaKind } from './limits';

/** User-facing text for a compression error, shared by the page panel and the editor. */
export function errorMessage(err: unknown, kind?: MediaKind): string {
  const code = (err as { code?: string } | null)?.code;
  const bytes = (err as { bytes?: number } | null)?.bytes ?? 0;
  switch (code) {
    case 'too-small':
      return t('errTooSmall', formatBytes(bytes));
    case 'not-reached':
      return kind === 'pdf' ? `${t('errNotReached', formatBytes(bytes))} ${t('hintPdfText')}` : t('errNotReached', formatBytes(bytes));
    case 'unsupported':
      return t('errUnsupported');
    case 'pdf-protected':
      return t('errPdfProtected');
    case 'pdf-signed':
      return t('errPdfSigned');
    case 'zip-protected':
      return t('errZipProtected');
    case 'zip64':
      return t('errZip64');
    case 'too-large':
      return t('errTooLarge');
    default:
      return t('errDecode');
  }
}
