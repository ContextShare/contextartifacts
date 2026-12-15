import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { canonicalVoice } from '../src/index.mjs';

// Five signed samples: -32768, -1, 0, 1, 32767.
const vector = Buffer.from(
  '524946462e00000057415645666d74201000000001000100803e0000007d000002001000' +
  '646174610a0000000080ffff00000100ff7f', 'hex');
const format = vector.subarray(20, 36);
const samples = vector.subarray(44);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function chunk(tag, value, length = value.length) {
  const bytes = Buffer.alloc(8 + value.length + (value.length % 2));
  bytes.write(tag);
  bytes.writeUInt32LE(length, 4);
  value.copy(bytes, 8);
  return bytes;
}

function riff(...chunks) {
  const bytes = Buffer.concat([Buffer.from('RIFF....WAVE'), ...chunks]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}

const fmt = chunk('fmt ', format);
const data = chunk('data', samples);
const junk = chunk('JUNK', Buffer.alloc(32));

test('known canonical vector is stable, independent of the input, and idempotent', () => {
  const original = Buffer.from(vector);
  const canonical = canonicalVoice(original);
  assert.deepEqual(canonical, vector);
  assert.deepEqual(original, vector);
  assert.deepEqual(canonicalVoice(canonical), vector);
  original[44] = 77;
  assert.deepEqual(canonical, vector);
  canonical[45] = 35;
  assert.equal(original[45], vector[45]);
});

test('discard metadata and padding, preserving sample bytes and canonical hash', () => {
  const metadata = chunk('LIST', Buffer.from('private'));
  const wrapped = riff(metadata, fmt, junk, data, chunk('fact', Buffer.alloc(0)), metadata);
  const result = canonicalVoice(wrapped);
  assert.deepEqual(result, vector);
  assert.equal(hash(result), hash(vector));
  assert.notEqual(hash(result), hash(wrapped));
  assert.deepEqual(canonicalVoice(riff(data, metadata, fmt)), vector);
});

test('remove correctly sized format extensions and honor a sliced Buffer', () => {
  for (const extension of ['0000', '0200ffaa']) {
    const extended = chunk('fmt ', Buffer.concat([format, Buffer.from(extension, 'hex')]));
    const wrapped = Buffer.concat([Buffer.alloc(3), riff(extended, data), Buffer.alloc(5)]);
    assert.deepEqual(canonicalVoice(wrapped.subarray(3, -5)), vector);
  }
});

test('require a real Buffer, a complete RIFF/WAVE prefix and exact container length', () => {
  for (const invalid of [null, {}, 'WAVE', new Uint8Array(vector)]) {
    assert.throws(() => canonicalVoice(invalid), TypeError);
  }
  for (const invalid of [Buffer.alloc(0), Buffer.from('<html>'), vector.subarray(0, 43)]) {
    assert.throws(() => canonicalVoice(invalid), /PCM WAV/);
  }
  for (const offset of [0, 8, 12, 36]) {
    const corrupted = Buffer.from(vector);
    corrupted[offset] |= 0x80;
    assert.throws(() => canonicalVoice(corrupted), /PCM WAV|identifier/);
  }
  for (const length of [0, vector.length - 9, vector.length - 7, 0xffffffff]) {
    const corrupted = Buffer.from(vector);
    corrupted.writeUInt32LE(length, 4);
    assert.throws(() => canonicalVoice(corrupted), /container length/);
  }
});

test('reject short chunk headers, overruns, missing odd-byte padding and trailing fragments', () => {
  for (let n = 1; n < 8; n++) {
    assert.throws(() => canonicalVoice(riff(fmt, data, Buffer.alloc(n))), /chunk header/);
  }
  const missingPad = chunk('LIST', Buffer.from('odd')).subarray(0, -1);
  for (const tail of [missingPad, chunk('JUNK', Buffer.alloc(0), 0xffffffff)]) {
    assert.throws(() => canonicalVoice(riff(fmt, data, tail)), /Truncated/);
  }
  assert.throws(() => canonicalVoice(riff(fmt, chunk('data', samples, 12))), /Truncated/);
});

test('exactly one format and one data chunk are required', () => {
  for (const bytes of [riff(fmt, junk), riff(junk, data), riff(junk)]) {
    assert.throws(() => canonicalVoice(bytes), /Missing/);
  }
  assert.throws(() => canonicalVoice(riff(fmt, data, fmt)), /Duplicate WAV format/);
  assert.throws(() => canonicalVoice(riff(fmt, data, junk, data)), /Duplicate WAV data/);
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(1), Buffer.alloc(3)]) {
    assert.throws(() => canonicalVoice(riff(fmt, chunk('data', bytes))), /complete PCM samples/);
  }
});

test('reject unsupported codecs, channels, rates, alignment, bit depth and malformed format chunks', () => {
  for (const [offset, value, width] of [
    [0, 3, 2], [2, 2, 2], [4, 44100, 4], [8, 16000, 4], [12, 4, 2], [14, 8, 2],
  ]) {
    const bad = Buffer.from(format);
    bad.writeUIntLE(value, offset, width);
    assert.throws(() => canonicalVoice(riff(chunk('fmt ', bad), data)), /mono/);
  }
  assert.throws(() => canonicalVoice(riff(chunk('fmt ', format.subarray(0, 15)), data)), /mono/);
  for (const bytes of [[0], [2, 0], [0, 0, 1, 2]]) {
    const bad = Buffer.concat([format, Buffer.from(bytes)]);
    assert.throws(() => canonicalVoice(riff(chunk('fmt ', bad), data)), /extension length/);
  }
});

test('accept a single sample and exactly 180 seconds, reject one more sample', () => {
  const limit = 180 * 32000;
  const single = riff(fmt, chunk('data', Buffer.from([1, 0])));
  assert.deepEqual(canonicalVoice(single), single);
  const maximum = riff(fmt, chunk('data', Buffer.alloc(limit, 0x55)));
  assert.deepEqual(canonicalVoice(maximum), maximum);
  assert.throws(() => canonicalVoice(riff(fmt, chunk('data', Buffer.alloc(limit + 2)))), /three minutes/);
});

test('the six MiB input budget includes metadata and the container', () => {
  const limit = 6 * 1024 * 1024;
  const padded = riff(fmt, chunk('JUNK', Buffer.alloc(limit - vector.length - 8)), data);
  assert.equal(padded.length, limit);
  assert.deepEqual(canonicalVoice(padded), vector);
  assert.throws(() => canonicalVoice(Buffer.alloc(limit + 1)), /six MiB/);
});
