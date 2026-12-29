import { HistoryConflictError, VersionHistory } from '@cdk/history';
import {
  assetLimits, type AssetDocument, type AssetHistory, type AssetRevision, type AssetTask, type TaskAsset,
} from '@/lib/task-assets/contract';
import { previewLink } from '@/lib/artifact-preview';
import { button, bytes, subtle } from './display';

type Props = {
  file: TaskAsset;
  task: AssetTask;
  disabled: boolean;
  read: <T>(query: string, signal: AbortSignal) => Promise<T>;
  conflict: () => void;
  edit: (content: string) => void;
  restore: (version: number) => Promise<void>;
};

export function TaskHistory({file, task, disabled, read, conflict, edit, restore}: Props) {
  const fits = (revision: AssetRevision) => task.changes < assetLimits.changes &&
    task.written_bytes + revision.size <= assetLimits.writtenBytes;

  return <VersionHistory<AssetRevision, AssetDocument> title="Document history"
    historyKey={task.id + '/' + file.id + '/' + file.version} disabled={disabled}
    loadPage={async (before, signal) => {
      const params = new URLSearchParams({history:'1'});
      if (before) params.set('before', before);
      const page = await read<AssetHistory>(params.toString(), signal);
      if (signal.aborted || page.id !== file.id) throw new Error();
      if (page.current_version !== file.version) {
        conflict();
        throw new HistoryConflictError('Document history has changed. Reload the saved version to see the latest edits.');
      }
      return page;
    }}
    getId={item => String(item.version)}
    isCurrent={item => item.version === file.version}
    summary={item => <>
      Version {item.version}{' '}
      <span className={'text-xs font-normal ' + subtle}>
        <time dateTime={item.updated_at}>{new Date(item.updated_at).toLocaleString()}</time> · {bytes(item.size)}
      </span>
    </>}
    loadRevision={async (item, signal) => {
      const doc = await read<AssetDocument>('version='+encodeURIComponent(item.version), signal);
      if (doc.file?.id !== file.id || doc.file.version !== item.version || doc.file.sha256 !== item.sha256 ||
          doc.file.size !== item.size || typeof doc.content !== 'string') throw new Error();
      return doc;
    }}
    preview={(doc, item) => <div className="space-y-2">
      <pre tabIndex={0} aria-label={'Version '+item.version+' contents'}
        className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-3 text-sm [overflow-wrap:anywhere] dark:bg-slate-800">
        {doc.content || 'Empty file.'}
      </pre>
      <p className={'break-all text-xs ' + subtle}>SHA-256 · <code>{item.sha256}</code></p>
      {/\.(json|html)$/i.test(file.name) && <a className={button} target="_blank" rel="noopener noreferrer"
        href={previewLink({task:task.id,pin:{asset_id:file.id,version:item.version,sha256:item.sha256}})}>
        Preview version {item.version} in Artifacts
      </a>}
      {!fits(item) && item.version !== file.version && <p className="text-sm text-amber-800 dark:text-amber-200">
        Restoring this version would exceed the task’s private storage limit.
      </p>}
    </div>}
    onEdit={doc => edit(doc.content)} editLabel={item => 'Edit version '+item.version}
    canRestore={(_,item) => fits(item)}
    onRestore={(_,item) => restore(item.version)} restoreLabel={item => 'Restore version '+item.version}
    confirmRestore="Restore this file as a new version? The current version will remain in history." />;
}
