import { approvalFolders, pinApprovalFolder, readApprovalPreview, visibleDemo } from '@features/approval/server';
import { approvalFolderQuery, approvalUpload } from '@/lib/artifact-preview';
import { oidcMember } from '@/lib/oidc-access';
import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { componentAvailable, componentEnabled } from '../component-settings';
import { db } from '../db';
import type { LifecycleTx } from '../session-writer-lock';
import { authenticateUi, type UiActor } from '../ui-auth';
import { CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '../web-session';
import { validAssetName } from './contract';
import { AssetError, change, confirmedProject, filters, validateId } from './input';
import { readAsset, readAttachment, taskStorage } from './storage';
import { attachment, findFile, folder, history, listing, lockTask, readDocument, save } from './store';

type Target = {task_id?: string; id?: string; attachment_id?: string; approvals?: true};
const headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'};
const json = (data: unknown, status = 200) => NextResponse.json(data, {status, headers});

function download(bytes: Buffer, name: string) {
  const filename = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  return new NextResponse(new Uint8Array(bytes), {headers: {
    ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
  }});
}

// A sender's filename is untrusted. Suggest a simple basename and an extension
// based on the server-normalized media type. Always force a download.
function mediaName(name: string, mime: string) {
  const ext = mime === 'image/webp' ? '.webp' : mime === 'audio/wav' ? '.wav' : '.bin';
  const safe = name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
  return 'attachment-' + Array.from(safe).filter(c => !/[\ud800-\udfff]/u.test(c)).join('') + ext;
}

function denied(): never {
  throw new AssetError(403, 'FORBIDDEN', 'Private task files are unavailable for this account.');
}

async function authorize(tx: LifecycleTx, request: NextRequest, actor: Extract<UiActor, {kind: 'user'}>, write: boolean) {
  if (!componentAvailable('contextartifacts')) denied();
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  const csrf = request.headers.get(CSRF_HEADER);
  if (!cookie || (write && !csrf)) denied();
  // Recheck the exact identity, including CSRF after reading the body. The
  // user's current grants and preferences are locked through publication.
  const [allowed] = await tx.execute(sql`
    SELECT 1 FROM web_sessions w JOIN users u ON u.id=w.user_id
    WHERE w.id_hash=${sha256Hex(cookie)} AND w.user_id=${actor.userId}
      AND w.expires_at>clock_timestamp() AND u.is_admin=${actor.isAdmin}
      AND u.component_preferences->'contextartifacts' IS DISTINCT FROM 'false'::jsonb
      AND ${oidcMember({strict:true})}
      ${write ? sql`AND w.csrf_hash=${sha256Hex(csrf!)}` : sql``}
    FOR SHARE OF u,w`);
  if (!allowed) denied();
}

export async function taskAssets(request: NextRequest, target: Target = {}) {
  try {
    if (request.headers.has('authorization')) return json({code: 'UNAUTHORIZED', error: 'Sign in with a browser account.'}, 401);
    const auth = await authenticateUi(request);
    if ('error' in auth) return json({code: auth.code, error: 'Verify your sign-in and reload the page.'}, auth.status);
    const actor = auth.actor;
    if (actor.kind !== 'user' || !componentAvailable('contextartifacts')) denied();
    if (target.approvals) {
      const query = approvalFolderQuery(request.nextUrl.searchParams);
      const pin = request.method === 'POST';
      if (!query || (pin ? !query.approval : request.method !== 'GET'))
        throw new AssetError(400,'INVALID_ASSET','Check the approval folder link.');
      const project = pin ? await confirmedProject(request) : undefined;
      return await db.transaction(async tx => {
        await authorize(tx,request,actor,pin);
        if (!await componentEnabled('contextapproval',actor.userId,tx)) denied();
        // Let the approval writer lock and verify the original question before
        // reading it here. Only a still-visible folder can report a conflict.
        const data = project && query.approval
          ? await pinApprovalFolder(tx,actor,query.approval,project)
          : await approvalFolders(tx,actor,query);
        if (pin && !data && await approvalFolders(tx,actor,query))
          throw new AssetError(409,'FOLDER_CHANGED','Refresh the folder and review its current project.');
        if (!data) throw new AssetError(404,'NOT_FOUND','The approval folder is unavailable.');
        if (pin && (!('folder' in data) || data.folder.id !== query.approval || data.folder.project_id !== project))
          throw new AssetError(409,'FOLDER_CHANGED','Refresh the folder and review its current project.');
        await authorize(tx,request,actor,pin);
        return json(data);
      });
    }
    const {task_id: task, id, attachment_id: media} = target;
    const write = request.method === 'POST' || request.method === 'PATCH';
    if (task !== undefined) validateId(task);
    if (id !== undefined) validateId(id, true);
    if (media !== undefined) validateId(media);
    const allowed = write || media ? [] : id ? ['download','history','before','version','sha256','approval_id'] : task ? ['attachment_page'] : ['page','q'];
    const {page, q, download: asFile, history: listVersions, before, version, sha256, approval} = filters(request.nextUrl.searchParams,...allowed);
    const body = write ? await change(request) : undefined;

    return await db.transaction(async tx => {
      await authorize(tx, request, actor, write);
      if (task) await lockTask(tx, actor, task, write);
      let response: NextResponse;
      if (!task) {
        const {configured, mounted} = await taskStorage(false);
        response = json({...await listing(tx, actor, q, page), storage: {configured, mounted}});
      } else if (body) {
        response = json(await save(tx, actor, task, id, body));
      } else if (media) {
        const file = await attachment(tx, actor, task, media);
        const bytes = await readAttachment(file.sha256, file.size);
        response = download(bytes, mediaName(file.name, file.mime));
      } else if (id && asFile) {
        const file = await findFile(tx, actor, task, id);
        const bytes = await readAsset(actor.userId, task, file.sha256, file.size);
        // Keep an untrusted HTML source inert when saved to disk as well.
        const label = validAssetName(file.name) ? file.name : 'note.txt';
        response = download(bytes, /\.html$/i.test(label) ? label + '.txt' : label);
      } else if (id && sha256 && version) {
        const missing = () => new AssetError(404, 'NOT_FOUND', 'The saved preview is unavailable for this task.');
        const pin = {asset_id:id.toLowerCase(),version,sha256};
        if (approvalUpload(pin)) {
          if (!approval) throw missing();
          const doc = await readApprovalPreview(tx,actor,approval,task,pin);
          if (!doc) throw missing();
          response = json(doc);
        } else {
          if (approval && !await visibleDemo(tx,actor,approval,task,pin)) throw missing();
          const doc = await readDocument(tx,actor,task,id,version);
          if (doc.file.sha256 !== sha256) throw missing();
          response = json(doc);
        }
      } else if (id) {
        response = json(listVersions ? await history(tx, actor, task, id, before)
          : await readDocument(tx, actor, task, id, version));
      } else {
        const {configured, mounted} = await taskStorage(false);
        response = json({...await folder(tx, actor, task, page), storage: {configured, mounted}});
      }
      // Expiry can pass while waiting for another writer or the filesystem.
      await authorize(tx, request, actor, write);
      return response;
    });
  } catch (error) {
    if (error instanceof AssetError) return json({code: error.code, error: error.message}, error.status);
    return json({code: 'ASSETS_UNAVAILABLE', error: 'Private task files are temporarily unavailable.'}, 503);
  }
}
