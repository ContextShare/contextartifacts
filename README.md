# @contextshare/contextartifacts

Artifacts owns the attachment explorer, private task files, previews, storage diagnostics and voice normalization.

## ContextShare integration

The full application imports the reviewed [host sources](src/host) and their
tests from the versioned package. The core build verifies every destination
and checksum before compiling. Host modules run inside the authenticated
application with its existing database, authorization and audit boundaries.
The plain build excludes these modules. Artifacts 0.3.14 requires core
0.4.97 or newer in the 0.4 series for this integration.

The original implementation and history through
[core 0.4.51](https://github.com/ContextShare/contextshare/tree/2b4b28f)
remain available for comparison. Make feature changes in this repository.
Jenkins checks the library on push. The core integration suite runs the host
tests from the packaged sources against a disposable database.

## Session attachments

Choose a file in **Attachments** to preview it or download a copy. The
Dashboard and Artifacts use the same viewer for images, audio and video.
Audio previews include WAV, MP3, Ogg, FLAC, MP4 audio and AAC. Playback
depends on your browser's codecs. **Download** remains available when the
browser cannot play a file.

## Attachment columns

On a wide screen, drag a divider above the files or focus it and press
the left or right arrow to resize a column. Your browser remembers each
width. Double-click a divider or press Home to restore its original width.
Screen readers announce the active sort column and direction.
Choose **Name**, **Size** or **Added** to sort from the table header.
The sort menu offers the same choices on a phone.

## Interactive previews

Use **Preview** on a private HTML or JSON file, or **Preview draft** in
the editor. The `contextshare.ui-demo.v1` format renders fictional data with
filters, tabs and expandable rows. Other JSON files open as source.
HTML uses an isolated frame with local styling and script-free controls.
The viewer has no project data bridge or external resources. Downloaded
HTML source has a .txt suffix. A pinned Approval link rechecks the question,
owner, session, project and exact file version. See the
[Artifacts guide](https://github.com/ContextShare/contextshare/blob/main/docs/components/artifacts.md).

## Approval previews

Open **Approval previews** in Artifacts, a project or a task folder to
browse private HTML pages attached by the waiting plugin. **Approval folder**
on a question opens `/artifacts?approval_folder=<UUID>`. Each folder uses
the approval ID under its linked project or, without a project, its task.
Select a saved revision and option to inspect the isolated page.
**Open approval** returns to the original question.

Some older approval folders appear under a task even though the task now
has a primary project. If you own the approval and the server can verify
an eligible project, open the folder and choose **Link to project**.
Check the project name and ID. Choose **Cancel** or press Escape to leave
the folder unchanged. After **Confirm link**, the breadcrumb and **Open
project** lead to the linked project. Previews remain private. The task,
session and original files stay in place.

When the project changes during review, choose **Refresh** and check the
new destination before confirming. Returning to a hidden tab refreshes
the folder for the original account. Review the destination again if the
confirmation closes. A refresh never submits or retries a link.
The folder API accepts a signed-in
owner’s CSRF-protected POST at
`/api/v1/artifacts/approvals?approval_folder=<UUID>` with
`{"project_id":"<reviewed project ID>","confirm":true}`. The server
rechecks the exact destination and returns the updated folder metadata.
Core migration 071 records the link separately from the original approval.

Core migration 070 keeps these immutable pages separate from writable task
files. The folder API returns metadata only. Each page read requires the
owner’s browser, both components enabled, the original session binding and
an exact approval, task, asset, version and digest. See the
[Codex upload instructions](https://github.com/ContextShare/contextshare/blob/main/docs/approval-adapter.md#attach-an-html-preview).

## Version history

Use the history button at the lower right of a private file, live preview
or editor. The dialog opens on the latest saved version. Scroll up for
newer versions or down for older ones, or use the navigation buttons.
Review the text and digest for Markdown, plain text, HTML or JSON. In the
editor, **Edit version** loads a local draft. **Apply** and **Confirm apply**
copy the selected version into a new save. A newer edit blocks the apply
until you reload. Earlier versions and pinned previews keep their original
content. Message attachments remain read-only. Core migration 056 records
the current pointer for existing files and each subsequent write.

The history view uses the pinned ContextShare CDK in `lib/ui/history.tsx`.

## Library entry point

Version 0.3.8 normalizes a single inbound voice recording to a minimal PCM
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

Jenkins runs the Node.js 22 checks on push. Tests use synthetic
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

### Shared components

Initialize the pinned [ContextShare CDK](https://github.com/ContextShare/contextsharecdk)
with `git submodule update --init --checkout -- lib` before packaging.
Jenkins runs `ci/verify.sh` on push. The host supplies React and the shared
controls at build time. Standalone library checks need no submodule.
