'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FolderOpen, FileText, Paperclip, PanelsTopLeft } from 'lucide-react';
import { SiteNav } from '@/components/site-nav';
import { Attachments } from '@/components/artifacts/explorer';
import { TaskFiles } from '@/components/artifacts/task-files';
import { ApprovalFolders } from '@/components/artifacts/approval-folders';
import { approvalFolderLink, approvalFolderQuery, previewLink, previewSource } from '@/lib/artifact-preview';
import { button, selected } from '@/components/artifacts/display';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings, useComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

export default function ArtifactsPage() {
  const router = useRouter();
  const {settings, failed} = useComponentSettingsState();
  const enabled = useComponentEnabled('contextartifacts');
  const approvals = useComponentEnabled('contextapproval');
  const [visible, setVisible] = useState(false);
  const [view, setView] = useState<'tasks'|'attachments'|'approvals'>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('approval_folder') ? 'approvals' : 'tasks');
  const tasks = !!settings?.editable && view === 'tasks';
  const folders = !!settings?.editable && view === 'approvals';
  const [dirty, setDirty] = useState(false);
  function show(next: typeof view) {
    if (view === next) return;
    if (dirty && !window.confirm('Discard unsaved changes to this task file?')) return;
    setDirty(false);
    setView(next);
    window.history.replaceState(window.history.state, '', next === 'approvals' ? approvalFolderLink() : '/artifacts');
  }
  useEffect(() => {
    function check() {
      const auth = uiAuthHeaders();
      if (!auth.Authorization && !auth['X-PCP-CSRF']) {
        setVisible(false);
        const params = new URLSearchParams(window.location.search);
        const folder = approvalFolderQuery(params);
        const pin = previewSource(params);
        const next = folder ? approvalFolderLink(folder) : pin ? previewLink(pin) : '/artifacts';
        router.replace('/login?next='+encodeURIComponent(next));
      } else setVisible(!document.hidden);
    }
    function hide() { setVisible(false); }
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', check);
    window.addEventListener('storage', check);
    check();
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('storage', check);
    };
  }, [router, settings]);

  return <>
    <SiteNav localFindOnly={tasks || folders} />
    <main className="mx-auto max-w-[92rem] space-y-5 px-4 pb-14 pt-6 text-slate-950 dark:text-slate-50 sm:px-6">
      <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight sm:text-3xl">
        <FolderOpen className="text-sky-700 dark:text-sky-300" aria-hidden /> Artifacts
      </h1>
      {failed ? <p role="alert">Unable to check access.{' '}
        <button className="underline" onClick={refreshComponentSettings}>Retry</button></p>
        : !settings ? <p role="status">Checking access…</p>
        : !enabled ? <p role="status">Artifacts is off.{' '}
          <Link href="/settings#components" className="underline">Manage components</Link></p>
        : <div className="space-y-4" hidden={!visible}>
          {settings.editable && <div role="group" aria-label="Artifact views" className="flex flex-wrap gap-2">
            <button type="button" className={button + (tasks ? ' ' + selected : '')}
              aria-pressed={tasks} onClick={() => show('tasks')}><FileText size={15} aria-hidden />Task files</button>
            <button type="button" className={button + (view === 'attachments' ? ' ' + selected : '')}
              aria-pressed={view === 'attachments'} onClick={() => show('attachments')}><Paperclip size={15} aria-hidden />Attachments</button>
            {approvals && <button type="button" className={button + (folders ? ' ' + selected : '')}
              aria-pressed={folders} onClick={() => show('approvals')}><PanelsTopLeft size={15} aria-hidden />Approval previews</button>}
          </div>}
          {tasks ? <TaskFiles active={visible} onDirty={setDirty} />
            : folders ? approvals ? <ApprovalFolders active={visible} /> : <p role="status">Approval is off.</p>
            : visible ? <Attachments /> : null}
        </div>}
    </main>
  </>;
}
