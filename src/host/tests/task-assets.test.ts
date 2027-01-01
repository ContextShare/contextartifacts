import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cdk from '@cdk/visible-read';
import { ApprovalFolders } from '../src/components/artifacts/approval-folders';
import { renderHtml } from './render-html';
import { assetLimits, validAssetName, validAssetText } from '../src/lib/task-assets/contract';
import { change, confirmedProject, filters, validateId } from '../src/lib/task-assets/input';
import * as mount from '../src/lib/task-assets/mount';
import { digest, readAsset, readAttachment, storeAsset, taskStorage } from '../src/lib/task-assets/storage';

function body(payload: unknown, method = 'POST', type = 'application/json') {
  return new Request('https://pcp.test', {method, headers: {'Content-Type': type}, body: JSON.stringify(payload)});
}

describe('Private approval folder reads', () => {
  const id = '9d997fb2-f6ad-4cdd-b193-ccce6e18b1c1';
  const detail = {folder:{id,task_id:'task',project_id:'project'},files:[]};
  function panel(query = id, active = true, bearer = '') {
    const search = '?approval_folder='+query;
    vi.stubGlobal('window', {location:{search}});
    vi.stubGlobal('document', {cookie:'__Host-pcp_csrf=first',hidden:false});
    vi.stubGlobal('localStorage', {getItem:() => bearer});
    const fetch = vi.fn();
    vi.stubGlobal('fetch',fetch);
    const visible = vi.spyOn(cdk,'useVisibleRead');
    const html = renderHtml(ApprovalFolders,{active});
    const [scope,load,options] = visible.mock.calls[0];
    return {html,scope,load,options,fetch};
  }
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('disables reads when the panel is inactive', () => {
    expect(panel(id,false).scope).toBeNull();
  });

  it('explains invalid links without loading a fallback list', () => {
    const {html,scope} = panel('all&task_id=task&project_id=project');
    expect(scope).toBeNull();
    expect(html).toContain('Check the approval folder link.');
  });

  it('binds automatic refreshes to the opening reader and never posts while opening the folder', async () => {
    const {load,options,fetch} = panel();
    const signal = new AbortController().signal;
    expect(options?.timeoutMs).toBe(30_000);
    fetch.mockResolvedValueOnce(Response.json(detail));
    const snapshot = await load(signal);
    expect(snapshot.data).toEqual(detail);
    expect(fetch).toHaveBeenCalledWith('/api/v1/artifacts/approvals?approval_folder='+id,{
      signal,headers:{'X-PCP-CSRF':'first'},cache:'no-store',credentials:'same-origin',redirect:'error',referrerPolicy:'no-referrer',
    });
    expect(snapshot.current()).toBe(true);
    document.cookie = '__Host-pcp_csrf=second';
    expect(snapshot.current()).toBe(false);
    await expect(load(signal)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['hidden','cancelled','break-glass'])('does not request metadata while %s', async condition => {
    const {load,fetch} = panel(id,true,condition==='break-glass' ? 'operator' : '');
    const request = new AbortController();
    if (condition==='hidden') Object.assign(document,{hidden:true});
    if (condition==='cancelled') request.abort();
    await expect(load(request.signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['hidden','cancelled','account changed'])('drops an in-flight response when %s', async condition => {
    const {load,fetch} = panel();
    const request = new AbortController();
    fetch.mockResolvedValueOnce(Response.json(detail));
    const response = load(request.signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    if (condition==='hidden') Object.assign(document,{hidden:true});
    if (condition==='cancelled') request.abort();
    if (condition==='account changed') document.cookie = '__Host-pcp_csrf=second';
    await expect(response).rejects.toThrow();
  });

  it('accepts a filtered list when the server clamps a page after a folder disappears', async () => {
    const {load,fetch} = panel('all&task_id=task&page=2');
    const result = {folders:[detail.folder],total:1,page:1,limit:20};
    fetch.mockResolvedValueOnce(Response.json(result));
    expect((await load(new AbortController().signal)).data).toEqual(result);
  });

  it.each(['all&task_id=other','all&project_id=other',id])('rejects folders outside %s', async query => {
    const {load,fetch} = panel(query);
    fetch.mockResolvedValueOnce(Response.json(query===id ? {folder:{id:'other'},files:[]} : {folders:[detail.folder]}));
    await expect(load(new AbortController().signal)).rejects.toThrow();
  });
});

describe('Private task input accepts only bounded, explicitly entered UTF-8 text', () => {
  it('uses the same UTF-8 text contract for imported and typed notes', () => {
    for (const usable of ['','\ufefffirst\r\nsecond','<script>as literal text</script>','雪 𠀀','a\tb']) {
      expect(validAssetText(usable)).toBe(true);
    }
    for (const invalid of [null,0,{},'binary\0file','\u0080','\ud800','\udfff']) {
      expect(validAssetText(invalid)).toBe(false);
    }
  });
  it('allows plain labels and rejects paths, control characters, hidden and executable names', () => {
    for (const name of ['notes.txt','My hand-off.md','Résumé 2.JSON','x.html','Draft.HTML','备忘录.txt','a'.repeat(92)+'.txt']) {
      expect(validAssetName(name)).toBe(true);
    }
    for (const value of [null,42,'', 'note','x.exe','x.html.exe','x.svg','x.htm','.env.txt',' foo.txt','foo .txt','aux.md',
      'NUL.txt','con.work.md','lpt1.txt','com¹.json','a:note.txt','x..md','x /x.md','a\\b.txt','../notes.txt',
      'foo%2f.txt','file.txt\r\n','f\u202e.md','a'.repeat(93)+'.txt','界'.repeat(80)+'.txt']) {
      expect(validAssetName(value)).toBe(false);
    }
  });

  it('requires a complete pin and rejects repeat keys or selectors on a download', () => {
    const parse = (q:string) => filters(new URLSearchParams(q),'history','version','download','approval_id','sha256');
    const approval = 'def53964-e157-4a6b-9c29-e83f312af506';
    const sha256 = 'a'.repeat(64);
    const q = 'version=1&sha256='+sha256+'&approval_id='+approval;
    expect(parse(q)).toMatchObject({version:1,approval,sha256});
    for (const bad of [q+'&download=1',q+'&history=1',q+'&sha256='+sha256,q+'&approval_id='+approval,
      'sha256='+sha256,'version=1&approval_id='+approval,'version=1&sha256=bad',q+'oops']) {
      expect(() => parse(bad)).toThrow();
    }
  });

  it('accepts only an explicit project confirmation in bounded JSON', async () => {
    const valid = {project_id:'project:checkout.v1',confirm:true};
    await expect(confirmedProject(body(valid))).resolves.toBe(valid.project_id);
    for (const input of [null, [], valid.project_id, {project_id:valid.project_id}, {...valid,confirm:false},
      {...valid,confirm:'true'}, {...valid,task_id:'other'}, {...valid,owner_id:'owner'},
      ...[null, 1, {}, '', '../project', 'a'.repeat(257)].map(project_id => ({...valid,project_id}))]) {
      await expect(confirmedProject(body(input))).rejects.toMatchObject({status:400,code:'INVALID_FOLDER'});
    }
    await expect(confirmedProject(body(valid,'POST','text/plain'))).rejects.toMatchObject({status:400});
    await expect(confirmedProject(body({...valid,project_id:'a'.repeat(2048)}))).rejects.toMatchObject({status:413});
  });

  it('preserves exact text and measures bytes across code points', async () => {
    const content = '💡'.repeat(assetLimits.bytes / 4);
    const input = {name:'note.md', content};
    await expect(change(body(input))).resolves.toEqual(input);
    await expect(change(body({...input, content: content+'a'}))).rejects.toMatchObject({status:413});
    const patch = {version:1,content:'\ufeffHi\r\n\t雪'};
    await expect(change(body(patch,'PATCH'))).resolves.toEqual(patch);
    await expect(change(body({name:'n.md',content:''}))).resolves.toMatchObject({content:''});
  });

  it('permits one bounded history selector and a restore from an older revision only', async () => {
    const parse = (q: string) => filters(new URLSearchParams(q), 'history', 'version', 'before', 'download');
    expect(parse('history=1&before=1024')).toMatchObject({history:true, before:1024});
    expect(parse('version=20')).toMatchObject({version:20, history:false});
    for (const q of ['history=0','history=1&version=2','before=2','history=1&before=01',
      'version=0','version=+1','version=1.0','version=1025','version=1&version=2',
      'history=1&download=1','version=2&download=1','history=1&before=5&before=4']) {
      expect(() => parse(q)).toThrow();
    }
    const restore = {version:2,restore_version:1};
    await expect(change(body(restore,'PATCH'))).resolves.toEqual(restore);
    await expect(change(body(restore))).rejects.toMatchObject({status:400});
    for (const restore_version of [null, '1', -1, 0, 0.5, 2, 3, 1025, {}]) {
      await expect(change(body({version:2,restore_version},'PATCH'))).rejects.toMatchObject({status:400});
    }
    for (const value of [{...restore,content:'x'}, {...restore,name:'other.md'}, {...restore,sha256:'x'},
      {version:'2',restore_version:1}, {version:1025,restore_version:1}]) {
      await expect(change(body(value,'PATCH'))).rejects.toMatchObject({status:400});
    }
  });

  it('rejects encodings, binary content, multipart, extra fields and ambiguous selectors', async () => {
    for (const content of [null, 1, {}, '\udfff', '\ud800', '\u0000', '\u001b']) {
      await expect(change(body({name:'note.md',content}))).rejects.toMatchObject({status:400});
    }
    for (const version of [null,'1',0, -1, 1.2, assetLimits.changes + 1]) {
      await expect(change(body({version,content:'x'},'PATCH'))).rejects.toMatchObject({status:400});
    }
    for (const payload of [null, [], {path:'/tmp',content:'x'}, {name:'a.md',content:'x',owner_user_id:'id'},
      {name:'a.md',content:'x',version:2}, {name:'a.md',encoding:'base64'}]) {
      await expect(change(body(payload))).rejects.toMatchObject({status:400});
    }
    await expect(change(body({name:'x.md',content:'x'},'POST','multipart/form-data'))).rejects.toMatchObject({status:400});
    const invalid = new Uint8Array([...Buffer.from('{"name":"n.md","content":"'),0xff,34,125]);
    await expect(change(new Request('https://pcp.test',{method:'POST',headers:{'content-type':'application/json'},
      body: invalid}))).rejects.toMatchObject({status:400});
    await expect(change(body({name:'a.md',content:'x'.repeat(500000)}))).rejects.toMatchObject({status:413});
    for (const q of ['page=01','page=1000000000','page=0','q=x&q=y','q=x%00','path=/','q='+ 'x'.repeat(161)]) {
      expect(() => filters(new URLSearchParams(q),'q','page')).toThrow();
    }
    for (const value of ['..','/etc','a\\b','%2e','a b','a'.repeat(257)]) {
      expect(() => validateId(value)).toThrow();
    }
  });
});

describe.skipIf(process.platform !== 'linux')('Private, immutable task storage (isolated temporary filesystem)', () => {
  let scratch: string, root: string, media: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(),'pcp-test-task-files-'));
    root = join(scratch,'notes');
    media = join(scratch,'media');
    await mkdir(root);
    await mkdir(media);
    vi.stubEnv('PCP_TASK_ASSET_DIR', root);
    vi.stubEnv('PCP_TASK_ASSET_HOST_DIR', '/private-host/notes');
    vi.stubEnv('PCP_BLOB_DIR', media);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (scratch?.startsWith(join(tmpdir(),'pcp-test-task-files-'))) await rm(scratch,{recursive:true,force:true});
  });
  function syntheticMount() {
    vi.spyOn(mount,'isAssetMount').mockImplementation(async path => path === root);
  }
  const bytes = Buffer.from('explicit input');
  const sha = digest(bytes);

  it('refuses unmounted and overlapping stores, and never reveals the host mapping to members', async () => {
    expect(await taskStorage(false)).toMatchObject({configured:true,mounted:false,host:null,available_bytes:null});
    await expect(storeAsset('one','t',bytes)).rejects.toMatchObject({code:'STORAGE_UNAVAILABLE'});
    expect(await readdir(root)).toEqual([]);
    syntheticMount();
    expect(await taskStorage(true)).toMatchObject({mounted:true,host:'/private-host/notes',capacity_bytes:expect.any(Number)});
    vi.stubEnv('PCP_TASK_ASSET_DIR', media);
    expect((await taskStorage(true)).configured).toBe(false);
    vi.stubEnv('PCP_TASK_ASSET_DIR', '../tmp');
    expect((await taskStorage(false)).configured).toBe(false);
  });

  it('isolates equal bytes by owner and task, deduplicates within scope and refuses corruption', async () => {
    syntheticMount();
    for (const [owner,task] of [['a','x'],['a','x'],['a','y'],['b','x']]) {
      expect(await storeAsset(owner,task,bytes)).toBe(sha);
      const dir = join(root,digest(owner),digest(task));
      expect(await readdir(dir)).toEqual([sha]);
      const stat = await lstat(join(dir,sha));
      expect(stat.mode & 0o077).toBe(0);
      expect(stat.nlink).toBe(1);
      expect(await readAsset(owner,task,sha,bytes.length)).toEqual(bytes);
    }
    const file = join(root,digest('a'),digest('x'),sha);
    const damaged = Buffer.alloc(bytes.length,97);
    await writeFile(file,damaged);
    await expect(readAsset('a','x',sha,bytes.length)).rejects.toMatchObject({status:503});
    await expect(storeAsset('a','x',bytes)).rejects.toMatchObject({status:503});
    expect(await readFile(file)).toEqual(damaged);
    expect(await readAsset('b','x',sha,bytes.length)).toEqual(bytes);
  });

  it('rejects symlinked directories, final objects and media even when a digest matches', async () => {
    syntheticMount();
    const outside = join(scratch,'outside');
    await mkdir(outside);
    await symlink(outside,join(root,digest('owner')));
    await expect(storeAsset('owner','t',bytes)).rejects.toMatchObject({status:503});
    expect(await readdir(outside)).toEqual([]);
    const leaf = join(root,digest('other'),digest('t'));
    await mkdir(leaf,{recursive:true});
    await writeFile(join(outside,sha),bytes);
    await symlink(join(outside,sha),join(leaf,sha));
    await expect(readAsset('other','t',sha,bytes.length)).rejects.toMatchObject({status:503});
    await expect(storeAsset('other','t',bytes)).rejects.toMatchObject({status:503});
    await symlink(outside,join(media,sha.slice(0,2)));
    await expect(readAttachment(sha,bytes.length)).rejects.toMatchObject({status:503});
    await expect(readAttachment('../anything',0)).rejects.toMatchObject({status:503});
    expect(await readFile(join(outside,sha))).toEqual(bytes);
  });

  it('charges physical orphans even with no metadata record', async () => {
    syntheticMount();
    const leaf = join(root,digest('one'),digest('t'));
    await mkdir(leaf,{recursive:true});
    await writeFile(join(leaf,digest('orphan')),Buffer.alloc(assetLimits.writtenBytes));
    await expect(storeAsset('one','t',bytes)).rejects.toMatchObject({code:'TASK_QUOTA'});
    expect(await readdir(leaf)).toEqual([digest('orphan')]);
  });
});
