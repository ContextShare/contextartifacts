import { RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ArtifactListing, AttachmentFile } from '@/lib/artifacts';
import { browserSession, uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { button, bytes, panel, subtle } from './display';
import { Files, Folders, type Filter } from './files';
import { lazyComponent } from '@cdk/lazy';
import { useVisibleRead } from '@cdk/visible-read';

const Preview = lazyComponent('attachment preview', () => import('./preview').then(m => m.Preview));

const initial: Filter = {folder: null, q: '', order: 'recent', page: 1, folder_page: 1};

function useListing(filter: Filter, active: boolean, current: () => boolean) {
  const router = useRouter();
  const { data, failed } = useVisibleRead<ArtifactListing>(active ? filter : null, async signal => {
    function checkOwner() {
      if (signal.aborted || document.hidden) throw Error();
      if (!current()) {
        refreshComponentSettings();
        throw Error();
      }
    }
    checkOwner();
    const params = new URLSearchParams({
      page: String(filter.page), folder_page: String(filter.folder_page), order: filter.order,
    });
    if (filter.folder) params.set('session', filter.folder);
    if (filter.q) params.set('q', filter.q);
    const response = await fetch('/api/v1/artifacts?' + params, { headers: uiAuthHeaders(), signal, cache: 'no-store', redirect: 'error' });
    checkOwner();
    if (response.status === 401 || response.status === 403) refreshComponentSettings();
    if (response.status === 401) router.replace('/login?next=/artifacts');
    if (!response.ok) throw Error();
    const data: ArtifactListing = await response.json();
    checkOwner();
    if (!data.storage || !Array.isArray(data.files) || !Array.isArray(data.folders)) throw Error();
    if (data.selected_folder && data.selected_folder.id !== filter.folder) throw Error();
    if (filter.folder && data.files.some(file => !data.selected_folder || file.session_id !== filter.folder)) throw Error();
    return { data, current };
  }, { timeoutMs: 30_000 });
  return failed ? null : data;
}

export function Attachments({active}: {active: boolean}) {
  // A hidden tab keeps its selection. Never replay its search under a new login.
  const [reader] = useState(browserSession);
  const current = reader?.current ?? (() => false);
  const [filter, setFilter] = useState(initial);
  const [chosen, setChosen] = useState<string>();
  const details = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const data = useListing(filter, active, current);
  const file = data?.files.find(row => row.id === chosen);
  function change(patch: Partial<Filter>) {
    setChosen(undefined);
    setFilter(old => ({...old, ...patch}));
    grid.current?.scrollIntoView({block: 'nearest'});
  }
  function open(row: AttachmentFile) {
    trigger.current = document.activeElement as HTMLElement;
    setChosen(row.id);
    requestAnimationFrame(() => {
      details.current?.focus({preventScroll: true});
      details.current?.scrollIntoView({block: 'nearest'});
    });
  }
  function close() {
    setChosen(undefined);
    trigger.current?.focus();
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">Session attachments
        <span className={'rounded-full bg-slate-100 px-2 py-1 text-xs font-normal dark:bg-slate-800 ' + subtle}>Read-only</span>
      </h2>
      <button type="button" className={button} disabled={data === undefined}
        onClick={() => change({})}><RefreshCw size={15} aria-hidden />Refresh files</button>
    </div>
    {data === undefined ? <p role="status" className={panel + ' p-6 text-sm'}>Loading attachments…</p>
      : !data ? <p role="alert" className={panel + ' p-6 text-sm'}>Unable to list attachments. Check your access and refresh files.</p>
      : <>
        <p className={'text-sm ' + subtle}>{data.references.toLocaleString()} attachments · {bytes(data.bytes)} across {data.sessions.toLocaleString()} {data.sessions === 1 ? 'session' : 'sessions'}</p>
        <div ref={grid} className={'grid min-w-0 items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)] ' +
          (file ? 'xl:grid-cols-[14rem_minmax(0,1fr)_21rem]' : '')}>
          <Folders data={data} filter={filter} change={change} />
          <Files data={data} filter={filter} change={change} open={open} current={file?.id} />
          {file && <div className="min-w-0 scroll-mt-20 rounded-xl outline-offset-2 lg:col-start-2 xl:col-start-3 xl:sticky xl:top-20"
            ref={details} tabIndex={-1} onKeyDown={e => { if (e.key === 'Escape') close(); }}>
            <Preview key={file.id} file={file} close={close} current={current} />
          </div>}
        </div>
      </>}
  </div>;
}
