import { describe, expect, it } from 'vitest';
import { canonicalVoice } from '@features/artifacts/voice';
import { normalizeMedia } from '../src/lib/media';

describe('Artifacts voice', () => {
  it('stores bounded voice audio without metadata and rejects malformed containers', async () => {
    const samples = Buffer.alloc(32000), header = Buffer.alloc(44);
    header.write('RIFF'); header.writeUInt32LE(36 + samples.length, 4); header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
    header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
    header.write('data', 36); header.writeUInt32LE(samples.length, 40);
    const bytes = Buffer.concat([header, samples]);
    expect(canonicalVoice(bytes)).toEqual(bytes);
    const [voice] = await normalizeMedia([{ kind: 'audio', name: 'voice.wav', data: bytes.toString('base64') }]);
    expect(voice.mime).toBe('audio/wav'); expect(voice.dataUrl).toMatch(/^data:audio\/wav;base64,/);
    expect(() => canonicalVoice(Buffer.from('<html>not audio</html>'))).toThrow(/PCM WAV/);
    const broken = Buffer.from(bytes); broken.writeUInt32LE(99999, 4);
    expect(() => canonicalVoice(broken)).toThrow(/length/);
  });
});
