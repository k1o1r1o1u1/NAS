#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8787);
const APP_DATA = path.resolve(process.env.NAS_APP_DATA || path.join(__dirname, 'storage'));
const TEMP_ROOT = path.join(APP_DATA, '.uploads');
const MAX_JSON = 1024 * 1024;
let VOLUMES = new Map();
function configuredVolumes(value) { return new Map(value.split(';').filter(Boolean).map(part => {
  const cut = part.indexOf('='); if (cut < 1) throw new Error('NAS_VOLUMES must use Label=/absolute/path entries');
  const label = part.slice(0, cut).trim(), diskPath = path.resolve(part.slice(cut + 1).trim());
  if (!/^[\w .-]+$/.test(label) || label === '.' || label === '..') throw new Error(`Invalid volume label: ${label}`);
  return [label, diskPath];
})); }
async function discoverVolumes() {
  // Linux's mount table includes real disks, USB disks, and network shares. Exclude
  // the Ubuntu root disk and kernel/runtime mounts so system files are never exposed.
  if (process.env.NAS_VOLUMES) return configuredVolumes(process.env.NAS_VOLUMES);
  if (process.platform !== 'linux') return new Map([['Files', path.resolve(process.env.NAS_ROOT || path.join(__dirname, 'storage'))]]);
  const virtual = new Set(['proc','sysfs','devtmpfs','devpts','tmpfs','cgroup','cgroup2','overlay','squashfs','securityfs','pstore','debugfs','tracefs','fusectl','mqueue','autofs','configfs','binfmt_misc','nsfs','ramfs']);
  const result = new Map();
  const mounts = await fsp.readFile('/proc/mounts','utf8');
  for (const row of mounts.split('\n')) {
    const [source, rawMount, type] = row.split(' '); if (!source || !rawMount || virtual.has(type)) continue;
    const mount = rawMount.replace(/\\040/g,' ').replace(/\\011/g,'\t').replace(/\\134/g,'\\');
    if (!mount.startsWith('/')) continue;
    let label = mount === '/' ? 'System' : path.basename(mount).replace(/[^\w .-]/g,'_') || 'Drive', i = 2, candidate = label;
    while (result.has(candidate)) candidate = `${label} ${i++}`;
    result.set(candidate, mount);
  }
  // Ensure a dedicated System entry even if not present in /proc/mounts
  if (!result.has('System')) {
    try {
      const rootStat = await fsp.stat('/');
      if (rootStat.isDirectory()) result.set('System', '/');
    } catch (e) { /* ignore */ }
  }
  return result;
}

async function init() { VOLUMES = await discoverVolumes(); await fsp.mkdir(TEMP_ROOT, { recursive: true }); }
function fail(res, code, message) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: message })); }
function sendJson(res, value, code = 200) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
function safePath(relative = '') {
  if (typeof relative !== 'string' || relative.includes('\0')) throw new Error('Invalid path');
  const normalized = displayPath(relative);
  if (!normalized || normalized === 'mnt') throw new Error('Choose a data drive first');
  const clean = path.posix.normalize('/' + normalized.replaceAll('\\', '/')).slice(1);
  const [volume, ...parts] = clean.split('/'); const root = VOLUMES.get(volume);
  if (!root) throw new Error('Choose a data drive first');
  const target = path.resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error('Path escapes selected drive');
  return target;
}
function safeName(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw new Error('Invalid item name');
  return name;
}
function requireItemPath(relative) { if (displayPath(relative).split('/').length < 2) throw new Error('This operation cannot target a data drive root'); }
function displayPath(relative = '') {
  const cleaned = String(relative || '').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  return cleaned === 'mnt' ? 'mnt' : cleaned;
}
async function body(req) {
  const parts = []; let bytes = 0;
  for await (const part of req) { bytes += part.length; if (bytes > MAX_JSON) throw new Error('Request too large'); parts.push(part); }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}
async function statItem(relative) {
  const full = safePath(relative); const st = await fsp.stat(full);
  return { name: path.basename(full), path: displayPath(relative), type: st.isDirectory() ? 'folder' : 'file', size: st.size, modified: st.mtimeMs };
}
async function list(relative = '') {
  const normalized = displayPath(relative);
  if (!normalized || normalized === 'mnt') return [...VOLUMES].map(([name, full]) => ({ name, path: name, type: 'folder', size: 0, modified: fs.statSync(full).mtimeMs })).sort((a,b)=>a.name.localeCompare(b.name));
  const full = safePath(normalized); const entries = await fsp.readdir(full, { withFileTypes: true });
  const results = await Promise.all(entries.filter(e => e.name !== '.uploads').map(async e => {
    if (e.isSymbolicLink()) return null;
    const st = await fsp.stat(path.join(full, e.name));
    return { name: e.name, path: displayPath(path.posix.join(relative, e.name)), type: e.isDirectory() ? 'folder' : 'file', size: st.size, modified: st.mtimeMs };
  }));
  return results.filter(Boolean).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.type === 'folder' ? -1 : 1));
}
async function volumeStats() { return Promise.all([...VOLUMES].map(async ([name, volume]) => {
    // Skip System volume for storage stats to avoid exposing system partition usage
    if (name === 'System') return null;
    const s = await fsp.statfs(volume);
    const block = Number(s.bsize), total = Number(s.blocks) * block, free = Number(s.bavail) * block;
    return { name, total, free, used: Math.max(0, total - free) };
  }).filter(Boolean)); }
function mime(name) { return { '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.pdf':'application/pdf','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif','.webp':'image/webp','.mp4':'video/mp4','.mp3':'audio/mpeg','.txt':'text/plain','.json':'application/json' }[path.extname(name).toLowerCase()] || 'application/octet-stream'; }
function contentDisposition(name, inline = false) { return `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`; }
function crc32(buf, c = ~0) { for (const b of buf) { c ^= b; for (const k=0;k<8;k++) c = (c>>>1) ^ (0xEDB88320 & -(c&1)); } return c; }
function u16(n) { const b=Buffer.alloc(2); b.writeUInt16LE(n); return b; } function u32(n) { const b=Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; } function u64(n) { const b=Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
async function zipFolder(res, relative) {
  const root = safePath(relative); const name = path.basename(root) + '.zip'; const records=[]; let offset=0;
  res.writeHead(200, { 'Content-Type':'application/zip', 'Content-Disposition':contentDisposition(name), 'Transfer-Encoding':'chunked' });
  async function add(dir, prefix='') {
    for (const ent of await fsp.readdir(dir, {withFileTypes:true})) {
      const disk=path.join(dir,ent.name), entry=(prefix ? prefix+'/' : '')+ent.name;
      if (ent.isDirectory()) { await add(disk, entry); continue; }
      const filename=Buffer.from(entry); const local=Buffer.concat([Buffer.from([0x50,0x4b,3,4,45,0,8,0,0,0,0,0,0,0]),u32(0),u32(0xffffffff),u32(0xffffffff),u16(filename.length),u16(0),filename]);
      res.write(local); let size=0, crc=~0; for await (const chunk of fs.createReadStream(disk)) { crc=crc32(chunk,crc); size+=chunk.length; if (!res.write(chunk)) await new Promise(resolve=>res.once('drain',resolve)); }
      crc=(~crc)>>>0; const descriptor=Buffer.concat([u32(0x08074b50),u32(crc),u64(size),u64(size)]); res.write(descriptor); records.push({filename,crc,size,offset}); offset += local.length + size + descriptor.length;
    }
  }
  await add(root);
  const centralStart=offset;
  for (const r of records) { const extra=Buffer.concat([u16(1),u16(24),u64(r.size),u64(r.size),u64(r.offset)]); const c=Buffer.concat([Buffer.from([0x50,0x4b,1,2,45,0,45,0,8,0,0,0,0,0,0,0]),u32(r.crc),u32(0xffffffff),u32(0xffffffff),u16(r.filename.length),u16(extra.length),u16(0),u16(0),u16(0),u32(0),u32(0xffffffff),r.filename,extra]); res.write(c); offset+=c.length; }
  const zip64Offset=offset, centralSize=offset-centralStart, zip64=Buffer.concat([u32(0x06064b50),u64(44),u16(45),u16(45),u32(0),u32(0),u64(records.length),u64(records.length),u64(centralSize),u64(centralStart)]), locator=Buffer.concat([u32(0x07064b50),u32(0),u64(zip64Offset),u32(1)]), end=Buffer.concat([u32(0x06054b50),u16(0),u16(0),u16(0xffff),u16(0xffff),u32(0xffffffff),u32(0xffffffff),u16(0)]);
  res.end(Buffer.concat([zip64,locator,end]));
}
async function handleApi(req, res, url) {
  const route = url.pathname;
  if (req.method === 'GET' && route === '/api/list') return sendJson(res, { path: displayPath(url.searchParams.get('path') || ''), items: await list(url.searchParams.get('path') || '') });
  if (req.method === 'GET' && route === '/api/volumes') return sendJson(res, { volumes: await volumeStats() });
  if (req.method === 'GET' && (route === '/api/download' || route === '/api/view')) {
    const relative=displayPath(url.searchParams.get('path') || ''), full=safePath(relative), st=await fsp.stat(full);
    if (st.isDirectory()) return zipFolder(res, relative);
    const inline=route === '/api/view';
    const range=req.headers.range; let start=0,end=st.size-1,code=200;
    if (range) { const match=/bytes=(\d*)-(\d*)/.exec(range); if (match) { start=match[1]?Number(match[1]):0; end=match[2]?Math.min(Number(match[2]),st.size-1):end; code=206; } }
    if (start > end || start >= st.size) return fail(res,416,'Invalid range');
    res.writeHead(code, { 'Content-Type':mime(full), 'Content-Disposition':contentDisposition(path.basename(full),inline), 'Accept-Ranges':'bytes', 'Content-Length':end-start+1, ...(code===206 ? {'Content-Range':`bytes ${start}-${end}/${st.size}`}:{}) }); fs.createReadStream(full,{start,end}).pipe(res); return;
  }
  if (req.method === 'POST' && route === '/api/folder') { const d=await body(req), name=safeName(d.name), target=safePath(path.posix.join(displayPath(d.parent || ''), name)); await fsp.mkdir(target); return sendJson(res, await statItem(path.posix.join(displayPath(d.parent || ''),name)),201); }
  if (req.method === 'POST' && route === '/api/rename') { const d=await body(req); requireItemPath(d.path); const name=safeName(d.name), old=safePath(d.path), dest=safePath(path.posix.join(path.posix.dirname(displayPath(d.path)),name)); await fsp.rename(old,dest); return sendJson(res,await statItem(path.posix.join(path.posix.dirname(displayPath(d.path)),name))); }
  if (req.method === 'POST' && route === '/api/move') { const d=await body(req); requireItemPath(d.path); const source=safePath(d.path), dest=safePath(path.posix.join(displayPath(d.destination || ''),path.basename(displayPath(d.path)))); if (source===dest) return fail(res,400,'Already in this folder'); await fsp.rename(source,dest); return sendJson(res,{ok:true}); }
  if (req.method === 'POST' && route === '/api/delete') { const d=await body(req); requireItemPath(d.path); await fsp.rm(safePath(d.path),{recursive:true,force:false}); return sendJson(res,{ok:true}); }
  if (req.method === 'POST' && route === '/api/upload') {
    const id=String(req.headers['x-upload-id'] || ''); const destination=displayPath(req.headers['x-upload-path'] || ''); let filename; try { filename=decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch { return fail(res,400,'Invalid filename'); } const index=Number(req.headers['x-chunk-index']); const total=Number(req.headers['x-chunk-total']);
    try { safeName(filename); } catch { return fail(res,400,'Invalid upload metadata'); } if (!/^[a-f0-9-]{16,64}$/i.test(id) || !filename || !Number.isInteger(index) || !Number.isInteger(total) || index<0 || index>=total) return fail(res,400,'Invalid upload metadata');
    const metaPath=path.join(TEMP_ROOT,id+'.json'), tempPath=path.join(TEMP_ROOT,id+'.part'); let meta;
    try { meta=JSON.parse(await fsp.readFile(metaPath,'utf8')); } catch { meta={destination,filename,total,next:0}; await fsp.writeFile(metaPath,JSON.stringify(meta)); }
    if (meta.destination!==destination || meta.filename!==filename || meta.total!==total || index!==meta.next) return fail(res,409,'Upload chunks must arrive in order');
    await new Promise((resolve,reject)=>{ const out=fs.createWriteStream(tempPath,{flags:index?'a':'w'}); req.pipe(out); out.on('finish',resolve); out.on('error',reject); req.on('error',reject); });
    meta.next++; if (meta.next===total) { const dest=safePath(path.posix.join(destination,filename)); await fsp.mkdir(path.dirname(dest),{recursive:true}); try { await fsp.rename(tempPath,dest); } catch (e) { if (e.code !== 'EXDEV') throw e; await fsp.copyFile(tempPath,dest); await fsp.unlink(tempPath); } await fsp.unlink(metaPath); return sendJson(res,{complete:true,item:await statItem(path.posix.join(destination,filename))}); }
    await fsp.writeFile(metaPath,JSON.stringify(meta)); return sendJson(res,{complete:false,next:meta.next});
  }
  return fail(res,404,'Not found');
}
async function serve(req,res) { const url=new URL(req.url,'http://localhost'); try { if (url.pathname.startsWith('/api/')) return await handleApi(req,res,url); const file=url.pathname==='/' ? 'index.html' : url.pathname.slice(1); const target=path.resolve(__dirname,'public',file); if (!target.startsWith(path.join(__dirname,'public')+path.sep)) return fail(res,403,'Forbidden'); const data=await fsp.readFile(target); res.writeHead(200,{'Content-Type':mime(target)}); res.end(data); } catch(e) { console.error(e); fail(res,e.code==='ENOENT'?404:e.code==='EEXIST'?409:400,e.message); } }
init().then(async()=>{ for (const [label, volume] of VOLUMES) { const st=await fsp.stat(volume); if (!st.isDirectory()) throw new Error(`${label} is not a directory`); } http.createServer(serve).listen(PORT,()=>console.log(`Lantern NAS at http://0.0.0.0:${PORT}\nDetected drives: ${[...VOLUMES].map(([n,p])=>`${n}=${p}`).join(', ') || 'none'}`)); });
