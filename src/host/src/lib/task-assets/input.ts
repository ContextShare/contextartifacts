import { assetLimits, type AssetChange, validAssetName, validAssetText } from './contract';

export class AssetError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function invalid(): never {
  throw new AssetError(400, 'INVALID_ASSET', 'Check the filename, text and version.');
}

function tooLarge(): never {
  throw new AssetError(413, 'FILE_TOO_LARGE', 'Use at most 64 KiB of UTF-8 text.');
}

export function unavailable(): never {
  throw new AssetError(503, 'STORAGE_UNAVAILABLE', 'The stored file or its directory is unavailable.');
}

export function quota(): never {
  throw new AssetError(507, 'TASK_QUOTA', 'This task has reached its private storage limit.');
}

export function validateId(value: string, uuid = false) {
  const allowed = uuid ? /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i : /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,255}$/;
  if (!allowed.test(value)) invalid();
}

function validVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= assetLimits.changes;
}

function readVersion(value: string | null) {
  if (value === null) return undefined;
  if (!/^[1-9]\d{0,3}$/.test(value) || !validVersion(Number(value))) invalid();
  return Number(value);
}

export function filters(query: URLSearchParams, ...allowed: string[]) {
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) invalid();
  }
  const page = query.get('page') ?? query.get('attachment_page') ?? '1';
  const q = query.get('q') ?? '';
  const history = query.has('history');
  const sha256 = query.get('sha256') ?? undefined;
  const approval = query.get('approval_id') ?? undefined;
  if (approval !== undefined) validateId(approval, true);
  if (approval !== undefined && !sha256) invalid();
  if (sha256 !== undefined && (!query.has('version') || !/^[0-9a-f]{64}$/.test(sha256))) invalid();
  const before = readVersion(query.get('before'));
  const version = readVersion(query.get('version'));
  if (!/^[1-9]\d{0,8}$/.test(page) || q.length > 160 || /[\x00-\x1f\x7f]/.test(q) ||
      (history && (query.get('history') !== '1' || version !== undefined)) || (before && !history) ||
      (query.has('download') && (query.get('download') !== '1' || history || version !== undefined))) invalid();
  return {page: Number(page), q: q.trim(), download: query.has('download'), history, before, version, sha256, approval};
}

// Even fully escaped JSON fits in this buffer. Never buffer an arbitrary stream.
const maxBody = 6 * assetLimits.bytes + 1024;
async function readBody(request: Request, limit = maxBody) {
  const type = request.headers.get('content-type');
  if (!type || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type) ||
      request.headers.has('content-encoding') || !request.body) invalid();
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) tooLarge();
  const reader = request.body.getReader();
  const buf = new Uint8Array(limit);
  let used = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (used + part.value.byteLength > limit) {
        void reader.cancel().catch(() => {});
        tooLarge();
      }
      buf.set(part.value, used);
      used += part.value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buf.subarray(0, used)));
  } catch (error) {
    if (error instanceof AssetError) throw error;
    invalid();
  } finally {
    reader.releaseLock();
  }
}

export async function confirmedProject(request: Request): Promise<string> {
  try {
    const input = await readBody(request,2048);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 2 ||
        input.confirm !== true || typeof input.project_id !== 'string') invalid();
    validateId(input.project_id);
    return input.project_id;
  } catch (cause) {
    if (!(cause instanceof AssetError)) throw cause;
    throw new AssetError(cause.status,'INVALID_FOLDER','Confirm the project shown for this approval folder.');
  }
}

export async function change(request: Request): Promise<AssetChange> {
  const item = await readBody(request);
  if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2) invalid();
  if (request.method === 'PATCH' && validVersion(item.version) && validVersion(item.restore_version) &&
      item.restore_version < item.version) return {version: item.version, restore_version: item.restore_version};
  if (!validAssetText(item.content)) invalid();
  if (Buffer.byteLength(item.content) > assetLimits.bytes) tooLarge();
  if (request.method === 'POST' && validAssetName(item.name)) return {name: item.name, content: item.content};
  if (request.method === 'PATCH' && validVersion(item.version)) return {version: item.version, content: item.content};
  invalid();
}
