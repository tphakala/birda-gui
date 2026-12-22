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

function write(name: string, data: Buffer): string {
  const file = path.join(dir, name);
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  writeFileSync(file, data);
  return file;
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
  return write(name, chunk('RIFF', Buffer.concat(body)));
}

/** Writes the metadata blocks of a one second 48 kHz mono FLAC, with the given Vorbis comments and no audio frames. */
function writeFlac(name: string, comments: Record<string, string>): string {
  const block = (type: number, body: Buffer) => {
    const header = Buffer.alloc(4);
    header.writeUInt8(type, 0);
    header.writeUIntBE(body.length, 1, 3);
    return Buffer.concat([header, body]);
  };
  const text = (value: string) => {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(Buffer.byteLength(value));
    return Buffer.concat([length, Buffer.from(value)]);
  };
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  // 20 bits sample rate, 3 bits channels - 1, 5 bits sample size - 1, 36 bits sample count.
  streamInfo.writeBigUInt64BE((48000n << 44n) | (15n << 36n) | 48000n, 10);
  const entries = Object.entries(comments).map(([key, value]) => text(`${key}=${value}`));
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.length);
  const LAST = 0x80;
  return write(
    name,
    Buffer.concat([
      Buffer.from('fLaC'),
      block(0, streamInfo),
      block(4 | LAST, Buffer.concat([text('test'), count, ...entries])),
    ]),
  );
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

  it('recognizes an AudioMoth by the artist tag when the comment names a deployment instead', async () => {
    const file = writeWav('deployment.wav', {
      IART: 'AudioMoth 24F319055FDF2205',
      ICMT: COMMENT.replace('by AudioMoth 24F319055FDF2205', 'during deployment 0123456789ABCDEF'),
    });
    const { audiomoth } = await getAudioMetadata(file);
    expect(audiomoth).toMatchObject({ deviceId: '24F319055FDF2205', recordedAt: '2025-05-14T21:38:05+03:00' });
  });

  it.each(['DESCRIPTION', 'COMMENT'])('reads an AudioMoth comment from the %s field of a FLAC', async (field) => {
    const file = writeFlac(`${field}.flac`, { ARTIST: 'AudioMoth 24F319055FDF2205', [field]: COMMENT });
    expect(await getAudioMetadata(file)).toMatchObject({
      durationSec: 1,
      sampleRate: 48000,
      audiomoth: { gain: 'medium', batteryV: 4.2, recordedAt: '2025-05-14T21:38:05+03:00' },
    });
  });

  it('finds the AudioMoth comment of a FLAC that also has another comment', async () => {
    const file = writeFlac('both.flac', { DESCRIPTION: COMMENT, COMMENT: 'Recorded at site 4, checked' });
    const { audiomoth } = await getAudioMetadata(file);
    expect(audiomoth?.recordedAt).toBe('2025-05-14T21:38:05+03:00');
  });

  it('has no metadata for a damaged file', async () => {
    const damaged = chunk('RIFF', Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', Buffer.alloc(8))]));
    expect(await getAudioMetadata(write('damaged.wav', damaged))).toEqual({
      durationSec: null,
      sampleRate: null,
      channels: null,
      audiomoth: null,
    });
  });

  it('has no AudioMoth data for a recording without its tags', async () => {
    const metadata = await getAudioMetadata(writeWav('plain.wav', {}));
    expect(metadata).toEqual({ durationSec: 1, sampleRate: 48000, channels: 1, audiomoth: null });
  });
});
