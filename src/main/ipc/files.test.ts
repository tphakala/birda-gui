import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../test-support/ipc-harness')).electronMock);

const { getAudioMetadata } = await import('./files');

const dir = mkdtempSync(path.join(os.tmpdir(), 'birda-gui-files-'));

afterAll(() => {
  rmSync(dir, { recursive: true });
});

function chunk(id: string, body: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
}

/** Writes one second of silence as a 48 kHz mono WAV, with the given RIFF INFO tags. */
function writeWav(name: string, info: Record<string, string>): string {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(48000, 4);
  fmt.writeUInt32LE(96000, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);
  const tags = Object.entries(info).map(([id, text]) => chunk(id, Buffer.from(`${text}\0`, 'latin1')));
  const list = tags.length > 0 ? [chunk('LIST', Buffer.concat([Buffer.from('INFO'), ...tags]))] : [];
  const body = [Buffer.from('WAVE'), chunk('fmt ', fmt), ...list, chunk('data', Buffer.alloc(96000))];
  const file = path.join(dir, name);
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  writeFileSync(file, chunk('RIFF', Buffer.concat(body)));
  return file;
}

const COMMENT =
  'Recorded at 21:38:05 14/05/2025 (UTC+3) by AudioMoth 24F319055FDF2205 at medium gain ' +
  'while battery was 4.2V and temperature was -0.7C.';

describe('getAudioMetadata', () => {
  it('reads the recording start, device and conditions from an AudioMoth header', async () => {
    const file = writeWav('audiomoth.wav', { IART: 'AudioMoth 24F319055FDF2205', ICMT: COMMENT });
    expect(await getAudioMetadata(file)).toEqual({
      durationSec: 1,
      sampleRate: 48000,
      channels: 1,
      audiomoth: {
        deviceId: '24F319055FDF2205',
        gain: 'medium',
        batteryV: 4.2,
        temperatureC: -0.7,
        recordedAt: '2025-05-14T21:38:05+03:00',
        timezoneOffsetMin: 180,
      },
    });
  });

  it('recognizes an AudioMoth by the comment when there is no artist tag', async () => {
    const { audiomoth } = await getAudioMetadata(writeWav('comment-only.wav', { ICMT: COMMENT }));
    expect(audiomoth?.deviceId).toBe('24F319055FDF2205');
  });

  it('has no AudioMoth data for a recording without its tags', async () => {
    const metadata = await getAudioMetadata(writeWav('plain.wav', {}));
    expect(metadata).toEqual({ durationSec: 1, sampleRate: 48000, channels: 1, audiomoth: null });
  });
});
