# @contextshare/contextartifacts

Version 0.1.0 normalizes a single inbound voice recording to a minimal PCM
WAV. It is a dependency-free Node.js 22 ESM library. It runs entirely in
memory, without storage, playback, account access or network calls.

```js
import { Buffer } from 'node:buffer';
import { canonicalVoice } from '@contextshare/contextartifacts';

// One silent 16-bit sample in a mono, 16 kHz WAV.
const input = Buffer.from(
  '524946462600000057415645666d74201000000001000100803e0000007d000002001000' +
  '64617461020000000000', 'hex');
const wav = canonicalVoice(input);
console.log(wav.length); // 46 bytes
```

## API and limits

`canonicalVoice(bytes)` accepts a Node.js `Buffer` containing one RIFF/WAVE
file, up to 6 MiB including metadata. It returns a new `Buffer` with a
44-byte WAV header and the original sample bytes. It never mutates the
input or resamples audio.

- Supply one `fmt ` chunk and one nonempty `data` chunk. The PCM format is
  mono, 16 kHz, 16 bits, two bytes per frame and 32,000 bytes per second.
  The maximum recording is 180 seconds (5,760,000 sample bytes).
- The parser checks the container length, printable chunk identifiers,
  complete chunk headers, payload bounds, word alignment and any declared
  format extension length. It discards format extensions and all auxiliary
  chunks. Malformed containers, unsupported formats and incomplete samples
  throw an error. A non-Buffer throws `TypeError`. Size limits throw
  `RangeError`.
- Bound the incoming request before decoding. The caller remains responsible
  for authentication, session grants, combined per-turn limits, storage
  quotas, original and normalized hashes, and authorized reads. This helper
  handles only inbound voice. It must never rewrite outbound delivery bytes.

## Offline checks

Run `node --test` in this directory with Node.js 22. Tests use synthetic
audio in memory and need no installation, files from users or network.

This implementation follows the pinned [voice format](https://github.com/ContextShare/contextshare/blob/9b1037404875e1553bf2bfd9dd07302c06ead25f/src/lib/audio-media.ts)
and [inbound budget](https://github.com/ContextShare/contextshare/blob/9b1037404875e1553bf2bfd9dd07302c06ead25f/src/lib/media.ts).
The [component boundary](https://github.com/ContextShare/contextshare/blob/9b1037404875e1553bf2bfd9dd07302c06ead25f/docs/plans/minimal-core-roadmap.md)
keeps references and permissions in core. The stricter framing checks reject
trailing partial headers, absent padding and malformed extensions before
returning any samples.

### Delivery

Jenkins runs the package tests offline and publishes the verified npm archive,
source and SHA-256 manifest to the private Linux worker registry keyed by full
Git commit. A successful job triggers the core integration pipeline through
its Jenkins upstream subscription. The application checks the current main
revision again before deployment. Package publication alone never deploys.
