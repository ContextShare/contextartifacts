import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { assetLimits, type AssetDocument, type AssetFolder, type AssetHistory, type AssetTaskListing } from '../src/lib/task-assets/contract';
import * as mount from '../src/lib/task-assets/mount';
import * as input from '../src/lib/task-assets/input';
import { digest } from '../src/lib/task-assets/storage';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = process.platform === 'linux' && !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
type Browser = {sessionValue:string; csrfValue:string};
type Options = {task?:string; id?:string; media?:string; query?:string; body?:unknown; account?:Browser|null; token?:string};
const group = 'fixture "private"';
const mediaBody = Buffer.from('synthetic task media');
const sha = digest(mediaBody);

describe.skipIf(!enabled)('Owner-only task files (disposable PostgreSQL and temporary mount fixture)', () => {
  const database = 'pcp_test_assets_' + randomUUID().replaceAll('-','');
  const host = '/host/private-task-files';
  let created = false;
  let raw: ReturnType<typeof postgres>;
  let scratch: string, root: string;
  let web: typeof import('../src/lib/web-session');
  let list: typeof import('../src/app/api/v1/artifacts/tasks/route');
  let folder: typeof import('../src/app/api/v1/artifacts/tasks/[task_id]/route');
  let document: typeof import('../src/app/api/v1/artifacts/tasks/[task_id]/[id]/route');
  let media: typeof import('../src/app/api/v1/artifacts/tasks/[task_id]/attachments/[attachment_id]/route');
  let user: Browser, admin: Browser, other: Browser;

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Task asset tests require a disposable database');
    const server = postgres(url.toString(),{max:1});
    try { await server.unsafe(`CREATE DATABASE "${database}"`); created = true; }
    finally { await server.end(); }
    url.pathname = '/' + database;
    scratch = await mkdtemp(join(tmpdir(),'pcp-db-task-files-'));
    root = join(scratch,'assets');
    const blobs = join(scratch,'media');
    await mkdir(root);
    await mkdir(join(blobs,sha.slice(0,2)),{recursive:true});
    await writeFile(join(blobs,sha.slice(0,2),sha),mediaBody);
    vi.stubEnv('DATABASE_URL',url.toString());
    vi.stubEnv('PCP_INSTANCE_SECRET',randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_APP_URL','https://pcp.test');
    vi.stubEnv('PCP_ARTIFACTS_ENABLED','true');
    vi.stubEnv('PCP_APPROVAL_ENABLED','true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',group);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','0');
    vi.stubEnv('PCP_TASK_ASSET_DIR',root);
    vi.stubEnv('PCP_TASK_ASSET_HOST_DIR',host);
    vi.stubEnv('PCP_BLOB_DIR',blobs);
    vi.spyOn(mount,'isAssetMount').mockImplementation(async path => path === root);
    const env = {...process.env,PCP_ADMIN_TOKEN:randomBytes(32).toString('hex')};
    execFileSync(process.execPath,['scripts/deploy-init.js'],{env,stdio:'pipe',timeout:20000});
    raw = postgres(url.toString(),{onnotice() {}});
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin,groups_json)
      SELECT name,'https://id.test',name,name,name='admin',jsonb_build_array(${group}::text)
      FROM (VALUES ('member'),('other'),('admin')) AS users(name)`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES
      ('one','Private %_ collection','member'),('two','Second task','member'),('secret','Private foreign','other'),
      ('own-admin','Admin task','admin'),('quota','Bounded writes','member'),('files','Bounded names','member'),
      ('races','Concurrent edits','member'),('link','Broken storage','member'),('transfer','Move ownership','member')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,class,archived,principal) VALUES
      ('valid','Multimedia','one','member','trusted',false,'astrbot:x:a'),
      ('foreign','Other owner','one','other','trusted',false,'x:other'),
      ('archived','Hidden','one','member','trusted',true,null),
      ('group','Public chat','one','member','group',false,null),
      ('wrong','Other task','two','member','trusted',false,null)`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('x:other','member','admin')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'm-'||id,id,1,'user','Sensitive message body',now() FROM sessions`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      SELECT 'att-'||id,id,'m-'||id,'private-key-'||id,${sha},${sha},${mediaBody.length},'image/webp',id||'.webp'
      FROM sessions`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      VALUES ('mismatch','valid','m-foreign','mismatch',${sha},${sha},${mediaBody.length},'image/webp','mismatch.webp')`;
    web = await import('../src/lib/web-session');
    user = await web.createWebSession('member');
    admin = await web.createWebSession('admin');
    other = await web.createWebSession('other');
    list = await import('../src/app/api/v1/artifacts/tasks/route');
    folder = await import('../src/app/api/v1/artifacts/tasks/[task_id]/route');
    document = await import('../src/app/api/v1/artifacts/tasks/[task_id]/[id]/route');
    media = await import('../src/app/api/v1/artifacts/tasks/[task_id]/attachments/[attachment_id]/route');
  },30000);

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await raw?.end();
    if (scratch?.startsWith(join(tmpdir(),'pcp-db-task-files-'))) await rm(scratch,{recursive:true,force:true});
    if (!created || !base) return;
    const server = postgres(base,{max:1});
    try { await server.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await server.end(); }
  });

  async function call({task: task_id, id, media: attachment_id, body, query = '', account = user, token}: Options) {
    const headers = new Headers();
    if (account) {
      headers.set('cookie',web.SESSION_COOKIE + '=' + account.sessionValue);
      if (account.csrfValue) headers.set(web.CSRF_HEADER,account.csrfValue);
    }
    if (token) headers.set('authorization','Bearer ' + token);
    const method = body === undefined ? 'GET' : id ? 'PATCH' : 'POST';
    if (body !== undefined) headers.set('content-type','application/json');
    const req = new NextRequest('https://pcp.test/api/v1/artifacts/tasks' + query,
      {headers,method,body:JSON.stringify(body)});
    const response = !task_id ? await list.GET(req)
      : attachment_id ? await media.GET(req,{params:{task_id,attachment_id}})
      : id ? await document[method === 'GET' ? 'GET' : 'PATCH'](req,{params:{task_id,id}})
      : await folder[method === 'GET' ? 'GET' : 'POST'](req,{params:{task_id}});
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    return response;
  }
  async function json<T = unknown>(opts: Options, status = 200): Promise<T> {
    const response = await call(opts);
    const value = await response.json();
    expect(response.status,value?.code).toBe(status);
    return value;
  }
  const create = (task: string, name: string, content: string) => json<AssetDocument>({task,body:{name,content}});

  it('restricts discovery to current owned tasks and limits storage details to signed-in admins', async () => {
    const result = await json<AssetTaskListing>({query:'?q=%25_&page=999999999'});
    expect(result).toMatchObject({limit:20,total:1,page:1,tasks:[{id:'one',attachment_count:1,file_count:0,
      changes:0,bytes:0,written_bytes:0}],storage:{configured:true,mounted:true}});
    expect(JSON.stringify(result)).not.toContain(host);
    const privileged = await json<AssetTaskListing>({account:admin});
    expect(privileged).toMatchObject({total:0,page:1,tasks:[],storage:{configured:true,mounted:true}});
    for (const row of [result,privileged,await json<AssetFolder>({account:admin,task:'own-admin'})]) {
      expect(row.storage).toEqual({configured:true,mounted:true});
      expect(JSON.stringify(row)).not.toContain(host);
      expect(JSON.stringify(row)).not.toContain(root);
    }
    const {GET} = await import('../src/app/api/v1/artifacts/storage/route');
    const settings = async (browser: Browser) => {
      const headers = {cookie: web.SESSION_COOKIE+'='+browser.sessionValue};
      const response = await GET(new NextRequest('https://pcp.test/api/v1/artifacts/storage',{headers}));
      expect(response.status).toBe(200);
      return (await response.json()).task;
    };
    expect(await settings(user)).toMatchObject({host:null,container:root,available_bytes:null,capacity_bytes:null});
    expect(await settings(admin)).toMatchObject({host,container:root,mounted:true});
    await json({account:admin,task:'one'},404);
    await json({account:other,task:'one'},404);
    await json({task:'secret'},404);
    await json({query:'?page=1&page=2'},400);
    await json({query:'?owner=other'},400);
    await json({task:'one',query:'?attachment_page=01'},400);
    await json({task:'one',query:'?path=/'},400);
  });

  it('pages only tasks with visible attachments, including children of an empty parent', async () => {
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('bulk-root','Page sample parent','member')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id)
      SELECT 'bulk-'||i,'Page sample '||i,'member','bulk-root' FROM generate_series(1,42) n(i)`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id)
      SELECT 's-'||i,'Media','bulk-'||i,'member' FROM generate_series(1,42) n(i)`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'item-'||i,'s-'||i,1,'user','Text',now() FROM generate_series(1,42) n(i)`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      SELECT 'file-'||i,'s-'||i,'item-'||i,'key-'||i,${sha},${sha},${mediaBody.length},'image/webp','file.webp'
      FROM generate_series(1,42,2) n(i)`;
    const query = '?q=page%20sample';
    const first = await json<AssetTaskListing>({query});
    const last = await json<AssetTaskListing>({query:query+'&page=999'});
    expect(first).toMatchObject({total:21,page:1,limit:20});
    expect(first.tasks).toHaveLength(20);
    expect(last).toMatchObject({total:21,page:2,limit:20,tasks:[{attachment_count:1}]});
    const ids = [...first.tasks,...last.tasks].map(task => task.id).sort();
    expect(ids).toEqual(Array.from({length:21},(_,i) => 'bulk-'+(2*i+1)).sort());
    await raw`DELETE FROM attachments WHERE session_id='s-1'`;
    expect(await json({query:query+'&page=2'})).toMatchObject({total:20,page:1});
  });

  it('keeps direct links to private files even when their task has no attachments', async () => {
    const task = 'bulk-private';
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Private notes only','member')`;
    const {file} = await create(task,'note.txt','hello');
    expect(await json({query:'?q=private%20notes'})).toMatchObject({total:0,page:1,tasks:[]});
    expect(await json({task})).toMatchObject({task:{file_count:1,attachment_count:0},files:[{id:file.id}]});
    expect(await json({task,id:file.id})).toMatchObject({content:'hello'});
  });

  it('checks grants, enabled state, CSRF and cookie identity again after the request body arrives', async () => {
    const opts = {task:'one',body:{name:'deny.txt',content:'must never appear'}};
    await json({account:null},401);
    await json({account:await web.createWebSession('member',new Date(Date.now()-86400000))},401);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','1');
    try { await json({token:'synthetic-agent'},401); }
    finally { vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','0'); }
    for (const csrfValue of ['',other.csrfValue]) await json({...opts,account:{...user,csrfValue}},403);
    for (const body of [{...opts.body,path:'other'}, {...opts.body,content:'a'.repeat(65537)}, {...opts.body,name:'../bad.txt'}]) {
      await json({...opts,body},body.content.length>65536 ? 413 : 400);
    }
    vi.stubEnv('PCP_ARTIFACTS_ENABLED','false');
    try { await json(opts,403); await json({account:admin},403); }
    finally { vi.stubEnv('PCP_ARTIFACTS_ENABLED','true'); }
    await raw`UPDATE users SET component_preferences='{"contextartifacts":false}' WHERE id='member'`;
    try { await json({},403); await json(opts,403); await json({task:'one',media:'att-valid'},403); }
    finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`; }
    await raw`UPDATE users SET groups_json=jsonb_build_array(${group+'-extra'}::text) WHERE id IN ('member','admin')`;
    try { await json(opts,403); await json({account:admin},403); }
    finally { await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text) WHERE id IN ('member','admin')`; }
    const expired = await web.createWebSession('member');
    const change = input.change;
    const probe = vi.spyOn(input,'change').mockImplementationOnce(async req => {
      const value = await change(req);
      await web.destroyWebSession(expired.sessionValue);
      return value;
    });
    try { await json({...opts,account:expired},403); expect(probe).toHaveBeenCalledOnce(); }
    finally { probe.mockRestore(); }
    expect((await json<AssetFolder>({task:'one'})).files).toEqual([]);
  });

  it('only serves active same-task media with a matching owned private session and message', async () => {
    const view = await json<AssetFolder>({task:'one',query:'?attachment_page=5'});
    expect(view).toMatchObject({task:{attachment_count:1},attachment_page:1,attachment_total:1,
      attachments:[{id:'att-valid',sha256:sha,ordinal:1,session_id:'valid'}]});
    expect(JSON.stringify(view)).not.toMatch(/mismatch|foreign|private-key-|Sensitive message|Public chat|Other task/);
    for (const media of ['att-foreign','att-group','att-archived','att-wrong','mismatch']) {
      await json({task:'one',media},404);
    }
    for (const account of [admin,other]) await json({task:'one',media:'att-valid',account},404);
    const response = await call({task:'one',media:'att-valid'});
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment;');
    expect(response.headers.get('x-accel-redirect')).toBeNull();
    expect(Buffer.from(await response.arrayBuffer())).toEqual(mediaBody);
    await raw`UPDATE sessions SET archived=true WHERE id='valid'`;
    try {
      await json({task:'one',media:'att-valid'},404);
      expect((await json<AssetFolder>({task:'one'})).attachments).toEqual([]);
      expect(await json({query:'?q=%25_'})).toMatchObject({total:0,tasks:[]});
    } finally { await raw`UPDATE sessions SET archived=false WHERE id='valid'`; }
  });

  it('round trips exact UTF-8 bytes, preserves older versions and prevents cross-account and cross-task reads', async () => {
    const task = 'one', name = 'Release notes.md', content = '\ufeffText\r\n🌐中文';
    const {file} = await create(task,name,content);
    const id = file.id;
    expect(file).toMatchObject({name,version:1,sha256:digest(content),size:Buffer.byteLength(content)});
    expect(await json({task,id})).toEqual({file,content});
    for (const account of [admin,other]) {
      await json({task,id,account},404);
      await json({task,id,account,query:'?download=1'},404);
      await json({task,id,account,body:{version:1,content:'no'}},404);
    }
    await json({task:'two',id},404);
    await json({task,id,query:'?download=0'},400);
    const response = await call({task,id,query:'?download=1'});
    expect(response.headers.get('content-disposition')).toContain('Release%20notes.md');
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(content));
    const current = await json<AssetDocument>({task,id,body:{version:1,content}});
    expect(current.file.version).toBe(1);
    const updated = await json<AssetDocument>({task,id,body:{version:1,content:'second'}});
    expect(updated.file.version).toBe(2);
    expect(await json({task,id,body:{version:1,content:'lost'}},409)).toMatchObject({code:'VERSION_CONFLICT'});
    expect(await json({task,id})).toEqual(updated);
    expect(await readFile(join(root,digest('member'),digest(task),digest(content)))).toEqual(Buffer.from(content));
    const view = await json<AssetFolder>({task});
    expect(view.task).toMatchObject({changes:2,file_count:1,bytes:6,written_bytes:Buffer.byteLength(content)+6});
    expect(JSON.stringify(view)).not.toContain('second');
  });

  it('never transfers the old owner’s documents with a reassigned task', async () => {
    const task = 'transfer';
    const original = await create(task,'a.txt','mine');
    const id = original.file.id;
    await json({task,id,body:{version:1,content:'later'}});
    await raw`UPDATE tasks SET owner_user_id='other' WHERE id=${task}`;
    await json({task},404);
    for (const account of [user,other,admin]) {
      for (const query of ['', '?history=1', '?version=1']) await json({task,id,account,query},404);
      await json({task,id,account,body:{version:2,restore_version:1}},404);
    }
    expect((await json<AssetFolder>({task,account:other})).files).toEqual([]);
    const next = await json<AssetDocument>({task,account:other,body:{name:'a.txt',content:'new owner'}});
    expect(next.file.id).not.toBe(original.file.id);
    expect(await json({task,account:other,id:next.file.id,query:'?version=1'})).toEqual(next);
    await raw`UPDATE tasks SET owner_user_id='member' WHERE id=${task}`;
    expect(await json({task,id,query:'?version=1'})).toEqual(original);
    await json({task,id:next.file.id,query:'?history=1'},404);
  });

  it('lists metadata only and restores exact historical bytes as a separate charged revision', async () => {
    const task = 'two', content = '\ufeffPrivate first draft\r\n雪';
    const first = await create(task,'handoff.md',content);
    const id = first.file.id;
    const second = await json<AssetDocument>({task,id,body:{version:1,content:'<b>plain</b>'}});
    await json({task,id,body:{version:2,content:second.content}});
    const selected = await json<AssetHistory>({task,id,query:'?history=1'});
    expect(selected).toMatchObject({id,current_version:2,next:null,
      items:[{version:2,sha256:second.file.sha256},{version:1,sha256:first.file.sha256}]});
    expect(JSON.stringify(selected)).not.toMatch(/Private first draft|<b>|handoff|member/);
    expect(await json({task,id,query:'?version=1'})).toEqual(first);
    expect(await json({task,id,query:'?version=2'})).toEqual(second);
    await json({task,id,query:'?version=3'},404);
    const body = {version:2,restore_version:1};
    for (const opts of [{task:'one'}, {task,account:admin}, {task,account:other}]) {
      await json({...opts,id,query:'?history=1'},404);
      await json({...opts,id,query:'?version=1'},404);
      await json({...opts,id,body},404);
    }
    await json({task,id,query:'?history=1',token:'synthetic-agent'},401);
    await json({task,id,body,account:{...user,csrfValue:''}},403);
    await json({task,id,body,query:'?version=1'},400);
    await json({task,query:'?history=1'},400);
    await raw`UPDATE users SET component_preferences='{"contextartifacts":false}' WHERE id='member'`;
    try {
      await json({task,id,query:'?history=1'},403);
      await json({task,id,query:'?version=1'},403);
      await json({task,id,body},403);
    } finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`; }
    const restored = await json<AssetDocument>({task,id,body});
    expect(restored).toMatchObject({file:{id,version:3,sha256:first.file.sha256,size:first.file.size},content});
    expect(await json({task,id,body},409)).toMatchObject({code:'VERSION_CONFLICT'});
    expect(await json({task,id,query:'?version=2'})).toEqual(second);
    expect(await json({task,id,query:'?version=3'})).toEqual(restored);
    expect(await json({task,id,body:{version:3,restore_version:1}})).toMatchObject({file:{version:4},content});
    expect(await json({task})).toMatchObject({task:{changes:4,written_bytes:3*first.file.size+second.file.size}});
    expect(await readdir(join(root,digest('member'),digest(task)))).toHaveLength(2);
  });

  it.each([
    ['md','# Old\n\nA **note**.'],['txt','First\r\nSecond'],['json','{"a":1}'],['html','<main>First page</main>'],
  ])('applies a saved %s version without changing either pin or accepting a stale review', async (extension,content) => {
    const task='apply-'+extension;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'History popup','member')`;
    const first=await create(task,'review.'+extension,content);
    const {id}=first.file;
    const next=await json<AssetDocument>({task,id,body:{version:1,content:'Revised.'}});
    const read=(doc:AssetDocument)=>json({task,id,query:'?version='+doc.file.version+'&sha256='+doc.file.sha256});
    expect(await read(first)).toEqual(first);
    const apply={version:next.file.version,restore_version:first.file.version};
    const saved=await json<AssetDocument>({task,id,body:apply});
    expect(saved).toMatchObject({file:{id,version:3,sha256:first.file.sha256},content});
    expect(await read(next)).toEqual(next);
    expect(await read(first)).toEqual(first);
    await json({task,id,body:apply},409);
    await json({task,id,body:{version:3,restore_version:2},account:other},404);
    expect(await json({task,id,query:'?history=1'})).toMatchObject({
      current_version:3,items:[{version:3},{version:2},{version:1}],next:null,
    });
  });

  it('backfills only the last known version of an older file, including after a repeated migration', async () => {
    const task = 'legacy';
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Legacy docs','member')`;
    const {file:{id}} = await create(task,'guide.md','last known');
    const migration = await readFile('drizzle/056_task_asset_versions.sql','utf8');
    await raw.begin(async tx => {
      await tx`UPDATE task_assets SET version=5 WHERE id=${id}::uuid`;
      await tx`DELETE FROM task_asset_versions WHERE asset_id=${id}::uuid`;
      await tx.unsafe(migration);
      await tx.unsafe(migration);
    });
    expect(await json({task,id,query:'?history=1'})).toMatchObject({current_version:5,items:[{version:5}],next:null});
    await json({task,id,query:'?version=4'},404);
    await json({task,id,body:{version:5,restore_version:4}},404);
    await json({task,id,body:{version:5,content:'new edit'}});
    expect(await json({task,id,body:{version:6,restore_version:5}})).toMatchObject({file:{version:7},content:'last known'});
    await raw`DELETE FROM task_assets WHERE id=${id}::uuid`;
    expect(await raw`SELECT 1 FROM task_asset_versions WHERE asset_id=${id}::uuid`).toHaveLength(0);
  });

  it('pages by version and serializes a restore against a concurrent edit', async () => {
    const task = 'paged';
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Paged docs','member')`;
    const {file:{id}} = await create(task,'guide.json','1');
    for (let version=1; version<22; version++) await json({task,id,body:{version,content:String(version+1)}});
    const page = await json<AssetHistory>({task,id,query:'?history=1'});
    expect(page.next).toBe('3');
    expect(page.items.map(item=>item.version)).toEqual(Array.from({length:20},(_,i)=>22-i));
    const race = await Promise.all([call({task,id,body:{version:22,restore_version:1}}),
      call({task,id,body:{version:22,content:'23'}})]);
    expect(race.map(response=>response.status).sort()).toEqual([200,409]);
    const latest = await race.find(response=>response.status===200)!.json();
    expect(latest.file.version).toBe(23);
    expect(await json({task,id})).toEqual(latest);
    const tail = await json<AssetHistory>({task,id,query:'?history=1&before='+page.next});
    expect(tail).toMatchObject({current_version:23,next:null,items:[{version:2},{version:1}]});
    expect(await json({task,id,query:'?version=1'})).toMatchObject({content:'1'});
  });

  it('leaves history unchanged after quota failures, failed writes and a damaged historical object', async () => {
    const task = 'damaged';
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Unavailable bytes','member')`;
    const {file:{id,sha256}} = await create(task,'history.txt','previous');
    const latest = await json({task,id,body:{version:1,content:'current'}});
    const history = await json({task,id,query:'?history=1'});
    const body = {version:2,restore_version:1};
    await raw`UPDATE task_assets SET written_bytes=${assetLimits.writtenBytes} WHERE id=${id}::uuid`;
    await json({task,id,body},507);
    await raw`UPDATE task_assets SET written_bytes=15 WHERE id=${id}::uuid`;
    vi.stubEnv('PCP_TASK_ASSET_DIR','');
    try { await json({task,id,body:{version:2,content:'rolled back'}},503); }
    finally { vi.stubEnv('PCP_TASK_ASSET_DIR',root); }
    await writeFile(join(root,digest('member'),digest(task),sha256),'tampered');
    await json({task,id,query:'?version=1'},503);
    await json({task,id,body},503);
    expect(await json({task,id})).toEqual(latest);
    expect(await json({task,id,query:'?history=1'})).toEqual(history);
  });

  it('serializes duplicate names and stale versions before publishing files', async () => {
    const task = 'races';
    const creations = await Promise.all(['Name.txt','name.TXT'].map((name,i) => call({task,body:{name,content:'create '+i}})));
    expect(creations.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await creations.find(r=>r.status===409)!.json()).toMatchObject({code:'NAME_CONFLICT'});
    const {file} = await creations.find(r=>r.status===200)!.json() as AssetDocument;
    const edits = await Promise.all(['A','B'].map(content => call({task,id:file.id,body:{version:1,content}})));
    expect(edits.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await edits.find(r=>r.status===409)!.json()).toMatchObject({code:'VERSION_CONFLICT'});
    expect(await readdir(join(root,digest('member'),digest(task)))).toHaveLength(2);
    expect((await json<AssetFolder>({task})).task).toMatchObject({changes:2,file_count:1});
  });

  it('charges changed versions and serializes the last allowed file and final byte', async () => {
    await raw`INSERT INTO task_assets(id,owner_user_id,task_id,name,sha256,size_bytes,written_bytes)
      SELECT gen_random_uuid(),'member','files','a-'||i||'.txt',${digest('')},0,0 FROM generate_series(1,31) n(i)`;
    const last = await Promise.all(['a.txt','b.txt'].map(name => call({task:'files',body:{name,content:'x'}})));
    expect(last.map(r=>r.status).sort()).toEqual([200,507]);
    const {file} = await create('quota','one.txt','x');
    await raw`UPDATE task_assets SET written_bytes=${assetLimits.writtenBytes - 1} WHERE id=${file.id}::uuid`;
    const bytes = await Promise.all(['aa.txt','bb.txt'].map(name => call({task:'quota',body:{name,content:'a'}})));
    expect(bytes.map(r=>r.status).sort()).toEqual([200,507]);
    await raw`UPDATE task_assets SET written_bytes=1, version=1023 WHERE id=${file.id}::uuid`;
    expect(await json({task:'quota',id:file.id,body:{version:1023,content:''}},507)).toMatchObject({code:'TASK_QUOTA'});
    expect((await json<AssetFolder>({task:'quota'})).task.changes).toBe(1024);
  });

  it('rolls back metadata when the bind is absent or a directory was redirected', async () => {
    const opts = {task:'link',body:{name:'draft.md',content:'secret words'}};
    vi.stubEnv('PCP_TASK_ASSET_DIR','');
    try {
      expect((await json<AssetFolder>({task:opts.task})).storage.configured).toBe(false);
      await json(opts,503);
    } finally { vi.stubEnv('PCP_TASK_ASSET_DIR',root); }
    const outside = join(scratch,'other');
    await mkdir(outside);
    await mkdir(join(root,digest('member')),{recursive:true});
    await symlink(outside,join(root,digest('member'),digest(opts.task)));
    const error = await json(opts,503);
    expect(JSON.stringify(error)).not.toContain(scratch);
    expect((await json<AssetFolder>({task:opts.task})).files).toEqual([]);
    expect(await readdir(outside)).toEqual([]);
  });
  it('isolates HTML file versions by owner and task and never serves executable HTML', async () => {
    const task = 'isolated-' + randomUUID();
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Preview','member')`;
    const content = '<details><summary>Example</summary>Private draft</details>';
    const {file} = await create(task,'example.html',content);
    const id = file.id;
    const query = '?version=1&sha256='+file.sha256;
    await json({task,id,body:{version:1,content:'<p>New head</p>'}});
    const result = await call({task,id,query});
    expect(result.headers.get('content-type')).toContain('application/json');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await result.json()).toMatchObject({file,content});
    await json({task,id,query:'?version=2&sha256='+file.sha256},404);
    await json({task:'two',id,query},404);
    await json({task,id,query,account:other},404);
    await json({task,id,query,account:admin},404);
    await json({task,id,query:query+'&approval_id='+randomUUID()},404);
    const source = await call({task,id,query:'?download=1'});
    expect(source.headers.get('content-disposition')).toContain('example.html.txt');
    expect(source.headers.get('content-type')).toBe('application/octet-stream');
    expect(source.headers.get('content-security-policy')).toContain('sandbox');
  });

  async function previewFolder(query:string, account:Browser | null = user) {
    const {GET} = await import('../src/app/api/v1/artifacts/approvals/route');
    const headers = new Headers();
    if (account) headers.set('cookie',web.SESSION_COOKIE+'='+account.sessionValue);
    const res = await GET(new NextRequest('https://pcp.test/api/v1/artifacts/approvals?'+query,{headers}));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    return res;
  }

  async function pinFolder(query:string, body:unknown, account:Browser | null, token?:string) {
    const {POST} = await import('../src/app/api/v1/artifacts/approvals/route');
    const headers = new Headers({'content-type':'application/json'});
    if (account) {
      headers.set('cookie',web.SESSION_COOKIE+'='+account.sessionValue);
      if (account.csrfValue) headers.set(web.CSRF_HEADER,account.csrfValue);
    }
    if (token) headers.set('authorization','Bearer '+token);
    const response = await POST(new NextRequest('https://pcp.test/api/v1/artifacts/approvals?'+query,
      {headers,method:'POST',body:JSON.stringify(body)}));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    return response;
  }

  async function previewFixture(project:string | null, owner='member') {
    const task = randomUUID(), session = randomUUID(), approval = randomUUID(), native = randomUUID();
    const content = '\ufeff<main>Saved draft · 雪</main>\n';
    const sha256 = digest(content);
    const bytes = Buffer.from(digest(JSON.stringify(['pcp.approval.html.v1',approval,1,'left',sha256])),'hex');
    bytes[6] = (bytes[6]&15) | 128;
    bytes[8] = (bytes[8]&63) | 128;
    const id = [0,4,6,8,10].map((i,n)=>bytes.toString('hex',i,[4,6,8,10,16][n])).join('-');
    const pin = {asset_id:id,version:1,sha256};
    const question = {title:'Preview options',options:[{id:'left',demo:pin}]};
    const history = [{action:'create',revision:1,revision_label:'2.1',question},{action:'cancel',revision:1}];
    if (project) await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES (${project},${project},'Project drafts',${owner})`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Private draft task',${owner})`;
    await raw`INSERT INTO sessions(id,title,task_id,project_id,owner_user_id,class,agent_name,device_id,external_key)
      VALUES (${session},'Private draft',${task},${project},${owner},'trusted','codex','laptop',${'laptop:codex:'+native})`;
    await raw`INSERT INTO approval_questions(id,owner_id,session_id,task_id,project_id,instance_id,device_id,agent,
      native_id,run_id,grant_created_at,state,can_clarify,request_hash,question,history,expires_at)
      VALUES (${approval},${owner},${session},${task},${project},'fixture','laptop','codex',${native},${randomUUID()},
        now(),'cancelled',false,'fixture',${raw.json(question)},${raw.json(history)},now())`;
    await raw`INSERT INTO approval_html_previews(approval_id,revision,option_id,asset_id,sha256,html)
      VALUES (${approval},1,'left',${id},${sha256},${content})`;
    const query = '?version=1&sha256='+sha256+'&approval_id='+approval;
    return {task,id,content,query,approval,session,pin,folder:'approval_folder='+approval};
  }

  it('requires owner confirmation of the exact current project before linking a task-only approval folder', async () => {
    // The shared admin is a non-owner in the adjacent folder visibility tests.
    const owner = randomUUID();
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin,groups_json)
      VALUES (${owner},'https://id.test',${owner},'Folder owner',true,jsonb_build_array(${group}::text))`;
    const browser = await web.createWebSession(owner);
    const p = await previewFixture(null,owner);
    const project = randomUUID(), replacement = randomUUID();
    const proposed = {project_id:project,confirm:true};
    const before = async () => (await (await previewFolder(p.folder,browser)).json()).folder;
    expect(await before()).not.toHaveProperty('pin_project');
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES
      (${project},${project},'Legacy drafts',NULL),(${replacement},${replacement},'Current drafts',NULL)`;
    await raw`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES (${p.task},${project},true)`;
    expect(await before()).toMatchObject({project_id:null,pin_project:{id:project,name:'Legacy drafts'}});
    for (const bad of ['approval_folder=all',p.folder+'&page=2',p.folder+'&'+p.folder])
      expect((await pinFolder(bad,proposed,browser)).status).toBe(400);
    for (const bad of [{project_id:project},{...proposed,confirm:false},{...proposed,task_id:p.task}])
      expect((await pinFolder(p.folder,bad,browser)).status).toBe(400);
    expect((await pinFolder(p.folder,proposed,null)).status).toBe(401);
    expect((await pinFolder(p.folder,proposed,browser,'agent')).status).toBe(401);
    for (const account of [admin,other]) expect((await pinFolder(p.folder,proposed,account)).status).toBe(404);
    for (const csrfValue of ['',other.csrfValue])
      expect((await pinFolder(p.folder,proposed,{...browser,csrfValue})).status).toBe(403);
    for (const component of ['contextartifacts','contextapproval']) {
      await raw`UPDATE users SET component_preferences=jsonb_build_object(${component}::text,false) WHERE id=${owner}`;
      try { expect((await pinFolder(p.folder,proposed,browser)).status).toBe(403); }
      finally { await raw`UPDATE users SET component_preferences='{}' WHERE id=${owner}`; }
    }
    await raw`UPDATE task_projects SET project_id=${replacement} WHERE task_id=${p.task} AND project_id=${project}`;
    const stale = await pinFolder(p.folder,proposed,browser);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({code:'FOLDER_CHANGED'});
    expect(await before()).toMatchObject({project_id:null,pin_project:{id:replacement,name:'Current drafts'}});

    const link = () => pinFolder(p.folder,{...proposed,project_id:replacement},browser);
    for (const res of [await link(),await link(),await previewFolder(p.folder,browser)]) {
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toMatchObject({folder:{id:p.approval,task_id:p.task,project_id:replacement,project_name:'Current drafts'},
        files:[{pin:p.pin}]});
      expect(data.folder).not.toHaveProperty('pin_project');
      expect(JSON.stringify(data)).not.toContain(p.content);
    }
    expect(await json({task:p.task,id:p.id,query:p.query,account:browser})).toMatchObject({content:p.content});
    expect(await raw`SELECT project_id FROM sessions WHERE id=${p.session}`).toMatchObject([{project_id:null}]);
  });

  it('lists private project and task approval folders and serves pinned JSON only, including closed revisions', async () => {
    const project = randomUUID();
    const p = await previewFixture(project), otherTask = await previewFixture(null);
    const {task,id,query,approval,pin,content} = p;
    const list = async (query:string) => {
      const res = await previewFolder(query);
      const data = await res.json();
      expect(res.status,data.code).toBe(200);
      expect(JSON.stringify(data)).not.toContain('Saved draft');
      return data;
    };
    const expected = {id:approval,project_id:project,project_name:'Project drafts',task_id:task,file_count:1};
    expect(await list('approval_folder=all&project_id='+project)).toMatchObject({total:1,folders:[expected]});
    expect(await list('approval_folder=all&task_id='+otherTask.task)).toMatchObject({total:1,
      folders:[{id:otherTask.approval,project_id:null,task_id:otherTask.task}]});
    expect(await list('approval_folder=all&task_id='+randomUUID())).toMatchObject({total:0,folders:[]});
    expect(await list(p.folder)).toMatchObject({folder:expected,
      files:[{name:'revision-1-left.html',label:'2.1',revision:1,option_id:'left',pin,size:Buffer.byteLength(content)}]});
    for (const bad of ['',p.folder+'&page=2',p.folder+'&'+p.folder,'approval_folder=all&project_id=p&task_id=t',
      'approval_folder=all&task_id=..','approval_folder=../','approval_folder=all&page=01'])
      expect((await previewFolder(bad)).status).toBe(400);
    const doc = await call({task,id,query});
    expect(doc.headers.get('content-type')).toContain('application/json');
    expect(doc.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await doc.json()).toEqual({file:{id,name:'revision-1-left.html',version:1,sha256:pin.sha256},content});
    await json({task:otherTask.task,id,query},404);
    for (const bad of ['', '?download=1','?history=1','?version=1',query.split('&approval_id')[0],
      query.replace(approval,otherTask.approval),query.replace(pin.sha256,'a'.repeat(64)),query.replace('version=1','version=2')])
      await json({task,id,query:bad},404);
    await json({task,id,body:{version:1,content:'replace'}},404);
    expect((await json<AssetFolder>({task})).files).toHaveLength(0);
    expect(await json({task,id,query})).toMatchObject({content});
    await raw`UPDATE approval_questions SET history='[]' WHERE id=${approval}`;
    await json({task,id,query},404);
    await raw`DELETE FROM sessions WHERE id=${p.session}`;
    expect(await raw`SELECT * FROM approval_html_previews WHERE approval_id=${approval}`).toHaveLength(0);
  });

  it('hides approval pages and folder metadata after opt-out, owner loss or session move, including from admins', async () => {
    const project = randomUUID(), p = await previewFixture(project);
    const {task,id,query,folder} = p;
    for (const account of [admin,other,null]) {
      await json({task,id,query,account},account ? 404 : 401);
      expect((await previewFolder(folder,account)).status).toBe(account ? 404 : 401);
      if (account) expect(await (await previewFolder('approval_folder=all',account)).json()).toMatchObject({total:0,folders:[]});
    }
    await json({task,id,query,token:'agent'},401);
    const blocked = async () => {
      await json({task,id,query},404);
      expect((await previewFolder(folder)).status).toBe(404);
    };
    for (const component of ['contextartifacts','contextapproval']) {
      await raw`UPDATE users SET component_preferences=jsonb_build_object(${component}::text,false) WHERE id='member'`;
      try {
        await json({task,id,query},component === 'contextartifacts' ? 403 : 404);
        expect((await previewFolder(folder)).status).toBe(403);
      } finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`; }
    }
    await raw`UPDATE projects SET owner_user_id='other' WHERE id=${project}`;
    await blocked();
    await raw`UPDATE projects SET owner_user_id='member' WHERE id=${project}`;
    await raw`UPDATE tasks SET owner_user_id='other' WHERE id=${task}`;
    await blocked();
    await raw`UPDATE tasks SET owner_user_id='member' WHERE id=${task}`;
    await raw`UPDATE sessions SET project_id=NULL WHERE id=${p.session}`;
    await blocked();
    await raw`UPDATE sessions SET project_id=${project},archived=true WHERE id=${p.session}`;
    await blocked();
  });

});
