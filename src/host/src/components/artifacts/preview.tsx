import { Download, ExternalLink, X } from 'lucide-react';
import Link from 'next/link';
import { AttachmentMedia, useAttachmentSource } from '@/components/attachment-media';
import type { AttachmentFile } from '@/lib/artifacts';
import { bytes, button, primary, panel, subtle } from './display';

export function Preview({ file, close, current }: { file: AttachmentFile; close: () => void; current: () => boolean }) {
  const {source, failed, retry} = useAttachmentSource(file.id, file.size, current);
  if (document.hidden || !current()) return null;

  return <section aria-label="File details" className={panel + ' space-y-4 p-4 text-sm'}>
    <header className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="break-all font-semibold">{file.name}</h2>
        <p className={'mt-1 break-all text-xs ' + subtle}>{file.mime} · {bytes(file.size)} · Read-only</p>
      </div>
      <button type="button" aria-label="Close file details" className={button} onClick={close}><X size={15} aria-hidden /></button>
    </header>
    <div className="grid min-h-24 place-items-center rounded-lg bg-slate-100 p-2 dark:bg-slate-950">
      {source ? <AttachmentMedia source={source} name={file.name} /> : failed ? <div role="alert">
        <p>Unable to load this attachment.</p>
        <button type="button" className="underline" onClick={retry}>Retry download</button>
      </div> : <span role="status">Loading file…</span>}
    </div>
    <div className="flex flex-wrap gap-2">
      {source && <a href={source.url} download={file.name} className={primary}><Download size={15} aria-hidden />Download</a>}
      <Link prefetch={false} href={'/dashboard?session=' + encodeURIComponent(file.session_id)} className={button}>
        <ExternalLink size={15} aria-hidden />Open session
      </Link>
    </div>
    <dl className="grid gap-3 break-words">
      <div><dt className={subtle}>Session</dt><dd>{file.session_title} · Message {file.ordinal}</dd></div>
      <div><dt className={subtle}>Added</dt><dd>{new Date(file.created_at).toLocaleString()}</dd></div>
      <div><dt className={subtle}>SHA-256 checksum</dt>
        <dd className="mt-1 break-all font-mono text-xs">{file.sha256}</dd></div>
    </dl>
  </section>;
}
