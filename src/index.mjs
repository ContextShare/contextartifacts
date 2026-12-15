import { Buffer } from 'node:buffer';

const inputLimit = 6 * 1024 * 1024;
const sampleRate = 16000;
const bytesPerFrame = 2;
const payloadLimit = 180 * sampleRate * bytesPerFrame;

function uint32(value) {
  const word = Buffer.alloc(4);
  word.writeUInt32LE(value);
  return word;
}

// The same fixed PCM descriptor validates the input and builds the output.
const pcm = Buffer.alloc(16);
pcm.writeUInt16LE(1, 0); // Integer PCM
pcm.writeUInt16LE(1, 2); // One channel
pcm.writeUInt32LE(sampleRate, 4);
pcm.writeUInt32LE(sampleRate * bytesPerFrame, 8);
pcm.writeUInt16LE(bytesPerFrame, 12);
pcm.writeUInt16LE(16, 14);

function validateFormat(chunk) {
  if (!chunk.subarray(0, pcm.length).equals(pcm)) {
    throw new Error('Expected mono, 16 kHz, 16-bit PCM with two bytes per frame.');
  }
  // WAVEFORMATEX can include a length-prefixed extension. Discard it.
  if (chunk.length !== pcm.length &&
      (chunk.length < 18 || chunk.readUInt16LE(16) !== chunk.length - 18)) {
    throw new Error('Inconsistent WAV format extension length.');
  }
}

/**
 * Validate an inbound voice recording and return an independent PCM WAV.
 * Preserve the samples exactly. Do not copy metadata or resample audio.
 */
export function canonicalVoice(bytes) {
  if (!Buffer.isBuffer(bytes)) throw new TypeError('Expected a WAV file in a Node.js Buffer.');
  if (bytes.length > inputLimit) throw new RangeError('Voice input exceeds six MiB.');
  // Latin-1 keeps all eight bits, so a high-bit alias cannot match a FourCC.
  if (bytes.length < 44 || bytes.toString('latin1', 0, 4) !== 'RIFF' ||
      bytes.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error('Expected a RIFF PCM WAV file.');
  }
  if (bytes.readUInt32LE(4) !== bytes.length - 8) throw new Error('Invalid RIFF container length.');

  let foundFormat = false;
  let samples;
  let cursor = 12;
  while (cursor < bytes.length) {
    if (bytes.length - cursor < 8) throw new Error('Incomplete WAV chunk header.');
    const tag = bytes.toString('latin1', cursor, cursor + 4);
    if (!/^[ -~]{4}$/.test(tag)) throw new Error('Invalid WAV chunk identifier.');
    const length = bytes.readUInt32LE(cursor + 4);
    const start = cursor + 8;
    const end = start + length;
    cursor = end + (length & 1);
    if (cursor > bytes.length) throw new Error('Truncated WAV chunk or missing padding.');

    if (tag === 'fmt ') {
      if (foundFormat) throw new Error('Duplicate WAV format chunk.');
      validateFormat(bytes.subarray(start, end));
      foundFormat = true;
    } else if (tag === 'data') {
      if (samples) throw new Error('Duplicate WAV data chunk.');
      if (length === 0 || length % bytesPerFrame !== 0) throw new Error('Expected complete PCM samples.');
      if (length > payloadLimit) throw new RangeError('Voice recording exceeds three minutes.');
      samples = bytes.subarray(start, end);
    }
  }
  if (!foundFormat || !samples) throw new Error('Missing WAV format or data chunk.');

  return Buffer.concat([
    Buffer.from('RIFF'), uint32(36 + samples.length), Buffer.from('WAVEfmt '),
    uint32(pcm.length), pcm, Buffer.from('data'), uint32(samples.length), samples,
  ]);
}
