import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Stand-in for Electron's ClientRequest and the response it emits. */
class FakeRequest extends EventEmitter {
  aborted = false;
  followed = 0;
  end = vi.fn();
  followRedirect(): void {
    this.followed++;
  }
  abort(): void {
    this.aborted = true;
  }
  respond(statusCode: number, ...chunks: string[]): void {
    const response = Object.assign(new EventEmitter(), { statusCode });
    this.emit('response', response);
    for (const chunk of chunks) response.emit('data', Buffer.from(chunk));
    response.emit('end');
  }
}

const h = vi.hoisted(() => ({ requests: [] as unknown[] }));
vi.mock('electron', () => ({
  net: {
    request: vi.fn(() => {
      const request = new FakeRequest();
      h.requests.push(request);
      return request;
    }),
  },
}));

const { fetchRemoteFile, isAllowedHop } = await import('./remote-file');

const URL_ = 'https://huggingface.co/x/resolve/main/coverage.png';
const start = (options: Partial<Parameters<typeof fetchRemoteFile>[1]> = {}) => {
  const file = fetchRemoteFile(URL_, { maxBytes: 10, timeoutMs: 1000, ...options });
  return { file, request: h.requests.at(-1) as FakeRequest };
};

beforeEach(() => {
  h.requests = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('isAllowedHop', () => {
  const mirror = new URL('https://mirror.example/x');
  it.each([
    ['https://mirror.example/y', true],
    ['https://huggingface.co/y', true],
    ['https://us.aws.cdn.hf.co/y', true],
    ['https://cdn-lfs.huggingface.co/y', true],
    ['http://mirror.example/y', false],
    ['https://evil.example/y', false],
    ['https://nothf.co/y', false],
    ['https://huggingface.co.evil.example/y', false],
    ['file:///etc/passwd', false],
  ])('%s: %s', (target, allowed) => {
    expect(isAllowedHop(new URL(target), mirror)).toBe(allowed);
  });
});

describe('fetchRemoteFile', () => {
  it('follows allowed redirects, relative ones too, and returns the file', async () => {
    const { file, request } = start();
    request.emit('redirect', 307, 'GET', '/api/resolve-cache/x');
    request.emit('redirect', 302, 'GET', 'https://us.aws.cdn.hf.co/x');
    request.respond(200, 'abc', 'def');
    await expect(file).resolves.toEqual(Buffer.from('abcdef'));
    expect(request.followed).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops at a redirect to another host, and at too many redirects', async () => {
    const other = start();
    other.request.emit('redirect', 302, 'GET', 'https://evil.example/x');
    await expect(other.file).rejects.toThrow('redirects to evil.example');
    expect(other.request).toMatchObject({ followed: 0, aborted: true });

    const loop = start();
    for (let i = 0; i < 6; i++) loop.request.emit('redirect', 302, 'GET', '/x');
    await expect(loop.file).rejects.toThrow('not allowed');
    expect(loop.request.followed).toBe(5);
  });

  it('stops a file that is too large', async () => {
    const { file, request } = start();
    request.respond(200, '123456', '789012');
    await expect(file).rejects.toThrow('larger than 10 bytes');
    expect(request.aborted).toBe(true);
  });

  it('rejects an error status, a network error and a timeout', async () => {
    const missing = start();
    missing.request.respond(404, 'no');
    await expect(missing.file).rejects.toThrow('status 404');

    const offline = start();
    offline.request.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
    await expect(offline.file).rejects.toThrow('ERR_INTERNET_DISCONNECTED');

    const slow = start();
    vi.advanceTimersByTime(1000);
    await expect(slow.file).rejects.toThrow('did not finish within 1 s');
    expect(slow.request.aborted).toBe(true);
  });

  it('rejects when the connection breaks off during the download', async () => {
    const { file, request } = start();
    const response = Object.assign(new EventEmitter(), { statusCode: 200 });
    request.emit('response', response);
    response.emit('data', Buffer.from('abc'));
    response.emit('error', new Error('net::ERR_CONNECTION_CLOSED'));
    await expect(file).rejects.toThrow('ERR_CONNECTION_CLOSED');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses an address that is not https without sending anything', async () => {
    await expect(fetchRemoteFile('http://huggingface.co/x', { maxBytes: 1, timeoutMs: 1 })).rejects.toThrow(
      'Not an https address',
    );
    expect(h.requests).toHaveLength(0);
  });
});
