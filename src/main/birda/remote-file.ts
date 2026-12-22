import { net } from 'electron';

const MAX_REDIRECTS = 5;

/** Whether a download may go to an address: https, on the host it started at or one Hugging Face serves files from. */
export function isAllowedHop(target: URL, start: URL): boolean {
  if (target.protocol !== 'https:') return false;
  return (
    target.host === start.host ||
    target.hostname === 'huggingface.co' ||
    target.hostname.endsWith('.huggingface.co') ||
    target.hostname.endsWith('.hf.co')
  );
}

/** Downloads a small file, without cookies, following only redirects isAllowedHop accepts. */
export function fetchRemoteFile(
  url: string,
  { maxBytes, timeoutMs }: { maxBytes: number; timeoutMs: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const start = new URL(url);
    if (!isAllowedHop(start, start)) {
      reject(new Error(`Not an https address: ${url}`));
      return;
    }
    const request = net.request({ url, redirect: 'manual', credentials: 'omit' });
    const fail = (error: Error): void => {
      clearTimeout(timer);
      reject(error);
      request.abort();
    };
    const timer = setTimeout(() => {
      fail(new Error(`${url} did not finish within ${timeoutMs / 1000} s`));
    }, timeoutMs);

    let current = start;
    let redirects = 0;
    // A redirect that is not followed before this handler returns ends the request.
    request.on('redirect', (_status, _method, location) => {
      const next = new URL(location, current);
      if (++redirects > MAX_REDIRECTS || !isAllowedHop(next, start)) {
        fail(new Error(`${url} redirects to ${next.host}, which is not allowed`));
        return;
      }
      current = next;
      request.followRedirect();
    });
    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        fail(new Error(`${url} answered with status ${response.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) fail(new Error(`${url} is larger than ${maxBytes} bytes`));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks));
      });
      response.on('error', fail);
    });
    request.on('error', fail);
    request.end();
  });
}
