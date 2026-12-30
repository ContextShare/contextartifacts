import { HistoryConflictError, HistoryPopup } from '@cdk/history';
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
  edit?: (content: string) => void;
  restore: (selected: AssetDocument) => Promise<void>;
};

export function TaskHistory({file, task, disabled, read, conflict, edit, restore}: Props) {
  const fits = (revision: AssetRevision) => task.changes < assetLimits.changes &&
    task.written_bytes + revision.size <= assetLimits.writtenBytes;

  return <HistoryPopup<AssetRevision, AssetDocument> title="Document history"
    triggerLabel={'Document history for '+file.name} dateTime={item => item.updated_at}
    historyKey={task.id + '/' + file.id + '/' + file.version} disabled={disabled}
    loadPage={async (before, signal) => {
      const params = new URLSearchParams({history:'1'});
      if (before) params.set('before', before);
      const page = await read<AssetHistory>(params.toString(), signal);
      if (signal.aborted || page.id !== file.id) throw new Error();
      if (page.current_version !== file.version || !before && page.items[0]?.sha256 !== file.sha256) {
        conflict();
        throw new HistoryConflictError('Artifacts found a newer version. Close history and reload the file before applying changes.');
      }
      return page;
    }}
    getId={item => String(item.version)}
    isCurrent={item => item.version === file.version}
    summary={item => <>
      {file.name} · Version {item.version}{' '}
      <span className={'text-xs font-normal ' + subtle}>· {bytes(item.size)}</span>
    </>}
    loadRevision={async (item, signal) => {
      const params = new URLSearchParams({version:String(item.version),sha256:item.sha256});
      const doc = await read<AssetDocument>(params.toString(), signal);
      if (signal.aborted || doc.file?.id !== file.id || doc.file.name !== file.name ||
          doc.file.version !== item.version || doc.file.sha256 !== item.sha256 ||
          doc.file.size !== item.size || typeof doc.content !== 'string') throw new Error();
      return doc;
    }}
    preview={(doc, item) => <div className="space-y-2">
      <pre tabIndex={0} aria-label={'Version '+item.version+' contents'}
        className="whitespace-pre-wrap rounded-lg bg-slate-100 p-3 font-mono text-sm leading-6 [overflow-wrap:anywhere] dark:bg-slate-800">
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
    onEdit={edit && (doc => edit(doc.content))} editLabel={item => 'Edit version '+item.version}
    canRestore={(_,item) => fits(item)}
    onRestore={restore} restoreLabel={item => 'Apply version '+item.version}
    confirmRestore={'Apply this version of '+file.name+' as a new version? All previous versions will remain available.'} />;
}
