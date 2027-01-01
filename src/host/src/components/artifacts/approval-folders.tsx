import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Eye, Folder, MessageSquare, RefreshCw } from 'lucide-react';
import { usePersonalRead } from '@/components/account-snapshot';
import {
  approvalFolderLink, approvalFolderParams, approvalFolderQuery, previewLink, type ApprovalFolder, type ApprovalFolderData,
} from '@/lib/artifact-preview';
import { samePersonalSession, uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { button, bytes, divider, hover, Pager, panel, primary, subtle } from './display';

function Scope({folder}: {folder:ApprovalFolder}) {
  const project = folder.project_id;
  return <a className={subtle+' break-words text-sm underline [overflow-wrap:anywhere]'}
    href={approvalFolderLink(project ? {project} : {task:folder.task_id})}>
    {project ? folder.project_name : folder.task_title} / approval
  </a>;
}

type Detail = Extract<ApprovalFolderData,{folder:ApprovalFolder}>;

function PageList({folder,files,link,saving,linked}: Detail & {
  link:(project:string)=>void; saving?:boolean; linked?:boolean;
}) {
  const target = folder.project_id === null ? folder.pin_project : undefined;
  const [review,setReview] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const project = useRef<HTMLAnchorElement>(null);
  const question = useId();
  useEffect(() => { if (linked) project.current?.focus(); },[linked]);
  function cancel() {
    if (saving) return;
    setReview(false);
    trigger.current?.focus();
  }
  return <section className={panel} aria-label="Approval folder">
    <header className="space-y-3 p-4" onKeyDown={event => {
      if (review && event.key === 'Escape') { event.preventDefault(); cancel(); }
    }}>
      <Scope folder={folder} />
      <h2 className="break-all font-mono text-base font-semibold">approval/{folder.id}/</h2>
      <p dir="auto" className="break-words [overflow-wrap:anywhere]">{folder.title}</p>
      <div className="flex flex-wrap gap-2">
        <a className={button} href={'/approvals?id='+folder.id}><MessageSquare size={15} aria-hidden /> Open approval</a>
        {folder.project_id && <a ref={project} className={button} href={'/projects/'+encodeURIComponent(folder.project_id)}>Open project</a>}
        <a className={button} href={'/artifacts?task_id='+encodeURIComponent(folder.task_id)}>Open task folder</a>
        {target?.id && target.name?.trim() && <button ref={trigger} type="button" className={button}
          aria-expanded={review} disabled={saving} onClick={() => setReview(!review)}>Link to project</button>}
      </div>
      {target && review && <div role="group" aria-labelledby={question} aria-busy={saving}
        className="min-w-0 space-y-2 rounded-lg bg-slate-50 p-3 text-sm [overflow-wrap:anywhere] dark:bg-slate-950">
        <p id={question}>Link this approval folder to <bdi className="font-semibold">{target.name}</bdi>?</p>
        <p className={subtle}>Project ID <code>{target.id}</code></p>
        <p>Saved previews stay private. The task and session stay where they are.</p>
        <div className="flex flex-wrap gap-2">
          <button autoFocus type="button" className={button} disabled={saving} onClick={cancel}>Cancel</button>
          <button type="button" className={primary} disabled={saving} onClick={() => link(target.id)}>
            {saving ? 'Linking…' : 'Confirm link'}
          </button>
        </div>
      </div>}
      {linked && <p role="status" className="text-sm [overflow-wrap:anywhere]">Folder linked to <bdi>{folder.project_name}</bdi>.</p>}
    </header>
    <ul>{files.map(file => <li key={file.pin.asset_id} className={'border-t '+divider}>
      <a className={'flex items-start gap-3 p-4 text-sm '+hover} aria-label={'Preview '+file.name}
        href={previewLink({task:folder.task_id,approval:folder.id,pin:file.pin})}>
        <Eye size={17} className="mt-0.5 shrink-0 text-sky-700 dark:text-sky-300" aria-hidden />
        <span className="min-w-0">
          <span className="block break-all font-medium">{file.name}</span>
          <span className={'mt-1 block text-xs [overflow-wrap:anywhere] '+subtle}>
            Revision {file.label} · {bytes(file.size)} · Read only
          </span>
        </span>
      </a>
    </li>)}</ul>
  </section>;
}

const unavailable = 'This approval folder is unavailable. Check your access and try again.';
type LinkState = {source:Detail; failed?:string; saving?:boolean; linked?:Detail};

export function ApprovalFolders({active}: {active:boolean}) {
  const [query,change] = useState(() => approvalFolderQuery(new URLSearchParams(window.location.search)));
  const key = query && '/api/v1/artifacts/approvals?' + approvalFolderParams(query);
  const [state,setState] = useState<LinkState>();
  const identity = useRef('');
  const pending = useRef<AbortController>();
  const {data: read, failed: readFailed, refresh} = usePersonalRead(active ? key : null, 30_000, async signal => {
    if (!key || !query || signal.aborted || document.hidden) throw new Error();
    const headers = uiAuthHeaders();
    const csrf = headers['X-PCP-CSRF'];
    if (headers.Authorization || !samePersonalSession(csrf)) throw new Error();
    const res = await fetch(key,{headers,cache:'no-store',credentials:'same-origin',redirect:'error',
      referrerPolicy:'no-referrer',signal});
    if (!res.ok) throw new Error();
    const data:ApprovalFolderData = await res.json();
    if (signal.aborted || document.hidden || !samePersonalSession(csrf)) throw new Error();
    if ('folder' in data) {
      if (!query.approval || data.folder?.id !== query.approval || !Array.isArray(data.files)) throw new Error();
    } else if (query.approval || !Array.isArray(data.folders) || data.folders.some(folder => !folder?.id ||
      (query.task && folder.task_id !== query.task) || (query.project && folder.project_id !== query.project))) throw new Error();
    identity.current = csrf;
    return data;
  });

  // Refreshing a folder discards its confirmation. Only a user action can issue a POST.
  useEffect(() => {
    if (readFailed) refreshComponentSettings();
    if (!read) identity.current = '';
    setState(undefined);
    return () => {
      pending.current?.abort();
      pending.current = undefined;
    };
  },[read,readFailed]);
  const current = state?.source === read ? state : undefined;
  const data = current?.linked ?? read;
  const error = readFailed ? unavailable : current?.failed;
  if (!query) return <p role="alert">Check the approval folder link.</p>;
  async function link(project:string) {
    if (!key || !query?.approval || !data || !('folder' in data) || data.folder.project_id !== null ||
        data.folder.pin_project?.id !== project || pending.current || document.hidden) return;
    const csrf = identity.current;
    const controller = new AbortController();
    pending.current = controller;
    const timeout = window.setTimeout(() => controller.abort(),30000);
    setState({source:data,saving:true});
    let failed = 'Could not verify the link. Refresh to check the current project.';
    try {
      if (!samePersonalSession(csrf)) throw new Error();
      const response = await fetch(key,{method:'POST',cache:'no-store',credentials:'same-origin',redirect:'error',
        referrerPolicy:'no-referrer',signal:controller.signal,
        headers:{'X-PCP-CSRF':csrf,'Content-Type':'application/json'},body:JSON.stringify({project_id:project,confirm:true})});
      if (response.status === 409) failed = 'The folder or project changed. Refresh and review the current project.';
      if ([401,403,404].includes(response.status)) failed = unavailable;
      if (!response.ok) throw new Error();
      const next:Detail = await response.json();
      if (next.folder?.id !== query.approval || next.folder.task_id !== data.folder.task_id ||
          next.folder.project_id !== project || !next.folder.project_name || !Array.isArray(next.files) ||
          controller.signal.aborted || !samePersonalSession(csrf)) throw new Error();
      if (pending.current === controller && !document.hidden) setState({source:data,linked:next});
    } catch {
      if (pending.current !== controller || document.hidden) return;
      if (!samePersonalSession(csrf)) failed = unavailable;
      if (failed === unavailable) refreshComponentSettings();
      setState({source:data,failed});
    } finally {
      window.clearTimeout(timeout);
      if (pending.current === controller) pending.current = undefined;
    }
  }
  function page(value:number) {
    if (!query) return;
    const next = {...query,page:value};
    window.history.replaceState(window.history.state,'',approvalFolderLink(next));
    change(next);
  }
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap gap-2">
      {(query.approval || query.project || query.task) &&
        <a href={approvalFolderLink()} className={button}><ArrowLeft size={15} aria-hidden /> All approval folders</a>}
      <button className={button+' ml-auto'} type="button" disabled={current?.saving} onClick={refresh}><RefreshCw size={15} aria-hidden /> Refresh</button>
    </div>
    {error ? <p role="alert">{error}</p>
      : !data ? <p role="status">Opening approval previews…</p>
      : 'folder' in data ? <PageList {...data} link={link} saving={current?.saving} linked={!!current?.linked} />
      : <section className={panel} aria-label="Approval folders">
        <h2 className="p-4 text-lg font-semibold [overflow-wrap:anywhere]">
          {query.project && data.folders[0]?.project_name ? data.folders[0].project_name+' / approval' :
            query.task && data.folders[0]?.task_title ? data.folders[0].task_title+' / approval' : 'Approval folders'}
        </h2>
        {!data.folders.length && <p className={'px-4 pb-4 text-sm '+subtle}>No approval previews here yet.</p>}
        <ul>{data.folders.map(folder => <li key={folder.id} className={'space-y-1 border-t p-4 '+divider}>
          <Scope folder={folder} />
          <a className={'flex min-w-0 items-start gap-2 rounded-md py-2 text-sm '+hover}
            href={approvalFolderLink({approval:folder.id})}>
            <Folder size={18} className="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <span className="min-w-0">
              <span className="block break-all font-mono font-medium">{folder.id}/</span>
              <bdi className="block [overflow-wrap:anywhere]">{folder.title}</bdi>
              <span className={subtle}>{folder.file_count} {folder.file_count === 1 ? 'file' : 'files'}</span>
            </span>
          </a>
        </li>)}</ul>
        {data.total > data.limit && <div className={'border-t p-3 '+divider}>
          <Pager label="approval folders" page={data.page} limit={data.limit} total={data.total} change={page} />
        </div>}
      </section>}
  </div>;
}
