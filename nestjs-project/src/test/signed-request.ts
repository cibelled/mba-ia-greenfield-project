import { request, type IncomingHttpHeaders } from 'node:http';
import storageConfig from '../config/storage.config';

export interface SignedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/**
 * GETs a presigned URL signed for the public storage host. That host is
 * unreachable from inside the container, so the request goes to the internal
 * host while sending the signed `Host` header, which is what SigV4 verifies.
 */
export function getSigned(
  url: string,
  headers: Record<string, string> = {},
): Promise<SignedResponse> {
  const signed = new URL(url);
  const internal = new URL(storageConfig().endpoint);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: internal.hostname,
        port: internal.port,
        path: `${signed.pathname}${signed.search}`,
        headers: { ...headers, Host: signed.host },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}
