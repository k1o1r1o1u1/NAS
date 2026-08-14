const $=s=>document.querySelector(s);let current='mnt',items=[];const CHUNK=8*1024*1024;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function fmt(bytes){
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  const units=['B','KB','MB','GB','TB','PB'];
  let value=Math.abs(Number(bytes));
  let unit=0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${(bytes < 0 ? '-' : '') + value.toFixed(decimals)} ${units[unit]}`;
}
function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('show'),2800)}
async function api(url,opt){const r=await fetch(url,opt);if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||r.statusText);return r.json()}
function crumbs(){let p='';const b=current==='mnt' ? [] : current.split('/');$('#crumbs').innerHTML=`<button data-p="">Mounted drives</button>${b.map(x=>{p+=`${p?'/':''}${x}`;return ` / <button data-p="${esc(p)}">${esc(x)}</button>`}).join('')}`;$('#crumbs').querySelectorAll('button').forEach(x=>x.onclick=()=>load(x.dataset.p))}
function previewable(i){return i.type==='file'&&/\.(pdf|png|jpe?g|gif|webp|avif|mp4|webm|mov|m4v|mp3|wav|ogg)$/i.test(i.name)}
function icon(i){return i.type==='folder'?'▰':/\.pdf$/i.test(i.name)?'▤':/\.(png|jpe?g|gif|webp|avif)$/i.test(i.name)?'▧':/\.(mp4|webm|mov|m4v)$/i.test(i.name)?'▷':'▱'}
function render(){const q=$('#search').value.toLowerCase(),v=items.filter(i=>i.name.toLowerCase().includes(q));$('#count').textContent=`${v.length} item${v.length===1?'':'s'}`;$('#empty').hidden=v.length!==0;$('#grid').innerHTML=v.map(i=>`<article class="card" data-path="${esc(i.path)}"><div class="file-icon ${i.type}">${icon(i)}</div><button class="more">⋮</button><h3 title="${esc(i.name)}">${esc(i.name)}</h3><p>${i.type==='folder'?'DRIVE / FOLDER':fmt(i.size)} · ${new Date(i.modified).toLocaleDateString()}</p></article>`).join('');$('#grid').querySelectorAll('.card').forEach(c=>{const i=items.find(x=>x.path===c.dataset.path);c.onclick=e=>{if(e.target.closest('.more,.menu'))return;i.type==='folder'?load(i.path):previewable(i)?view(i.path):downloadFile(i.path)};c.querySelector('.more').onclick=e=>{e.stopPropagation();menu(c,i)}})}
async function load(p=current){
  try {
    const pathValue = p || 'mnt';
    const d = await api('/api/list?path=' + encodeURIComponent(pathValue));
    current = d.path || 'mnt';
    items = d.items || [];
    $('#title').textContent = current === 'mnt' ? 'Mounted drives' : current.split('/').at(-1);
    crumbs();
    render();
  } catch (e) { toast(e.message); }
}
function menu(c,i){document.querySelectorAll('.menu').forEach(x=>x.remove());const m=document.createElement('div');m.className='menu';m.innerHTML=`${previewable(i)?'<button data-a="view">Preview</button>':''}<button data-a="download">Download</button><button data-a="rename">Rename</button><button data-a="move">Move to…</button><button data-a="delete">Delete</button>`;c.append(m);m.onclick=async e=>{const a=e.target.dataset.a;if(!a)return;if(a==='view')view(i.path);if(a==='download')downloadFile(i.path);if(a==='rename')rename(i);if(a==='move')ask('Move to drive/folder','',d=>mutate('/api/move',{path:i.path,destination:d},'Moved'));if(a==='delete'&&confirm(`Delete ${i.name}? This cannot be undone.`))await mutate('/api/delete',{path:i.path},'Deleted');m.remove()};setTimeout(()=>document.addEventListener('click',()=>m.remove(),{once:true}),0)}
async function downloadFile(p){
  const url = '/api/download?path=' + encodeURIComponent(p);
  const response = await fetch(url);
  if (!response.ok) throw new Error((await response.json().catch(()=>({}))).error || response.statusText);
  const total = Number(response.headers.get('Content-Length')) || 0;
  const reader = response.body.getReader();
  const chunks=[]; let loaded=0;
  transfer(true,'Downloading',p.split('/').at(-1) || 'file',0);
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    transfer(true,'Downloading',p.split('/').at(-1) || 'file', total ? Math.min(100, (loaded / total) * 100) : 0);
  }
  const blob = new Blob(chunks, { type: response.headers.get('Content-Type') || 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = p.split('/').at(-1) || 'download';
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(a.href);
  transfer(false);
  toast('Download complete');
}
function view(p){window.open('/api/view?path=' + encodeURIComponent(p), '_blank', 'noopener')}
async function storage(){
  try {
    const {volumes:v}=await api('/api/volumes');
    const t=v.reduce((a,x)=>a+x.total,0), u=v.reduce((a,x)=>a+x.used,0);
    $('#storageText').textContent=v.length ? `${fmt(u)} / ${fmt(t)}` : 'No drives';
    $('#storageBar').style.width = t ? `${Math.min(100, (u / t) * 100)}%` : '0%';
    const root=$('#driveUsage');
    if (!v.length) { root.innerHTML=''; return; }
    root.innerHTML = v.map(d => {
      const pct = d.total ? Math.min(100, (d.used / d.total) * 100) : 0;
      return `<div class="drive-row"><div class="drive-head"><span>${esc(d.name)}</span><span>${fmt(d.used)} / ${fmt(d.total)}</span></div><i><em style="width:${pct}%"></em></i></div>`;
    }).join('');
  } catch {
    $('#storageText').textContent='Unavailable';
    $('#driveUsage').innerHTML='';
  }
}
async function mutate(url,data,msg){try{await api(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});toast(msg);load();storage()}catch(e){toast(e.message)}}
function ask(t,v,fn){$('#dialogTitle').textContent=t;const i=$('#dialogInput'),d=$('#renameDialog');i.value=v;d.showModal();i.focus();d.onclose=()=>{if(d.returnValue==='confirm'&&i.value.trim())fn(i.value.trim())}}
function rename(i){ask('Rename',i.name,n=>mutate('/api/rename',{path:i.path,name:n},'Renamed'))}
$('#newFolder').onclick=()=>{if(!current || current === 'mnt')return toast('Open a drive first');ask('New folder','',n=>mutate('/api/folder',{parent:current,name:n},'Folder created'))};
function transfer(on,title,text,pct=0){$('#transfer').hidden=!on;if(on){$('#transferTitle').textContent=title;$('#transferText').textContent=text;$('#transferBar').style.width=`${Math.min(100,pct)}%`}}
function sendChunk(chunk,h,progress){return new Promise((ok,bad)=>{const x=new XMLHttpRequest();x.open('POST','/api/upload');Object.entries(h).forEach(([k,v])=>x.setRequestHeader(k,v));x.upload.onprogress=e=>progress(e.loaded);x.onerror=()=>bad(new Error('Network error'));x.onload=()=>x.status>=200&&x.status<300?ok():bad(new Error(x.responseText||x.statusText));x.send(chunk)})}
async function upload(fs){
  if (!current || current === 'mnt') return toast('Open a drive before uploading');
  const all=[...fs].filter(Boolean); if (!all.length) return;
  const total = all.reduce((a,f)=>a + f.size, 0) || 1;
  let doneBytes = 0;
  for (let fileIndex = 0; fileIndex < all.length; fileIndex++) {
    const f = all[fileIndex];
    const rel = f.webkitRelativePath || f.name;
    const parts = Math.max(1, Math.ceil(f.size / CHUNK));
    const id = (crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/-/g,'');
    const bits = rel.split('/');
    const name = bits.pop();
    const dest = [current, ...bits].filter(Boolean).join('/');
    let sentForFile = 0;
    try {
      for (let n = 0; n < parts; n++) {
        const start = n * CHUNK;
        const end = Math.min(f.size, start + CHUNK);
        const chunk = f.slice(start, end);
        await sendChunk(chunk, {
          'X-Upload-ID': id,
          'X-Upload-Path': dest,
          'X-File-Name': encodeURIComponent(name),
          'X-Chunk-Index': String(n),
          'X-Chunk-Total': String(parts)
        }, loaded => {
          const cumulative = doneBytes + sentForFile + loaded;
          const pct = Math.min(100, (cumulative / total) * 100);
          transfer(true, `Uploading ${f.name}`, `${fileIndex + 1}/${all.length} · ${fmt(cumulative)} / ${fmt(total)}`, pct);
        });
        sentForFile += chunk.size;
      }
      doneBytes += f.size;
      transfer(true, `Uploading ${f.name}`, 'Finalizing upload…', 100);
      toast(`${f.name} uploaded`);
    } catch (e) {
      toast(`Upload failed: ${f.name}`);
      console.error(e);
    }
  }
  transfer(false);
  load();
  storage();
}
$('#upload').onchange=e=>{upload(e.target.files);e.target.value=''};$('#uploadFolder').onchange=e=>{upload(e.target.files);e.target.value=''};$('#refresh').onclick=()=>{load();storage()};$('#search').oninput=render;$('#recent').onclick=()=>{items.sort((a,b)=>b.modified-a.modified);render()};const z=$('#dropzone');['dragenter','dragover'].forEach(x=>z.addEventListener(x,e=>{e.preventDefault();z.style.background='#e8f3ed'}));['dragleave','drop'].forEach(x=>z.addEventListener(x,e=>{e.preventDefault();z.style.background=''}));z.addEventListener('drop',e=>upload(e.dataTransfer.files));load();storage();
