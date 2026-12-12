import { parse } from 'node:path';

const FALLBACK_BASENAME = 'video';
// Printable ASCII except the quote and backslash, which end or escape the
// quoted `filename` value.
const UNSAFE_ASCII = /[^\x20-\x21\x23-\x5b\x5d-\x7e]/g;

/**
 * `attachment` disposition for downloading the processed MP4 under the name
 * the owner uploaded, with the extension replaced by `.mp4` (phase-03-videos/TD-07).
 * The name is user input, so non-ASCII names get an ASCII `filename` fallback
 * plus an RFC 5987 `filename*` (RFC 6266 §4.3).
 */
export function attachmentDisposition(originalFilename: string): string {
  const base = parse(originalFilename).name.trim() || FALLBACK_BASENAME;
  const filename = `${base}.mp4`;
  const ascii = filename.replace(UNSAFE_ASCII, '_');
  if (ascii === filename) {
    return `attachment; filename="${filename}"`;
  }
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
