// Helpers shared by every studio page.
export const JSZIP_URL = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
let jszipPromise = null;

export const el = id => document.getElementById(id);

export function slugify(s){
  // NFD splits an accented letter into base + combining mark, so stripping the
  // marks folds Natta/Kalakshetra to ASCII rather than deleting the letters.
  return (s||'').toString().trim()
    .normalize('NFD').replace(/[̀-ͯ]/g,'')
    .replace(/[^A-Za-z0-9._-]+/g,'-')
    .replace(/^-+|-+$/g,'')
    .toLowerCase();
}
export function escapeHtml(s){
  return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
export function downloadBlob(blob, filename){
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(()=>URL.revokeObjectURL(url), 1500);
}
export const canvasToBlob = (cv, type, q) => new Promise(res=>cv.toBlob(res, type, q));
export function loadImage(src){
  return new Promise((res, rej)=>{
    const i = new Image();
    i.onload = ()=>res(i);
    i.onerror = ()=>rej(new Error('Could not decode image.'));
    i.src = src;
  });
}

export function baseName(shot){
  const parts = [slugify(shot.bani) || 'bani', slugify(shot.movement) || 'movement', slugify(shot.tag) || 'tag'];
  return parts.join('-');
}
// Collisions get -2, -3 rather than silently overwriting. Oldest capture keeps
// the clean name, so re-exporting a session is stable.
export function resolveNames(shots, ext){
  const seen = new Map();
  const out = new Map();
  for(const shot of [...shots].reverse()){
    const base = baseName(shot);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    out.set(shot.id, `${base}${n > 1 ? '-'+n : ''}.${ext}`);
  }
  return out;
}

export function loadJSZip(){
  if(jszipPromise) return jszipPromise;
  jszipPromise = new Promise((resolve, reject)=>{
    const s = document.createElement('script');
    s.src = JSZIP_URL;
    s.onload = ()=>resolve(window.JSZip);
    s.onerror = ()=>reject(new Error('Could not load JSZip from the CDN — check the connection.'));
    document.head.appendChild(s);
  }).catch(err=>{ jszipPromise = null; throw err; });
  return jszipPromise;
}

/* ---------- server ---------- */
export async function api(path, { json, ...opt } = {}){
  const headers = { 'X-Adavu': '1' };
  if(json !== undefined){ headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(json); }
  let r;
  try{ r = await fetch(path, { ...opt, headers }); }
  catch{ throw new Error('No connection to the server.'); }
  if(r.ok) return r.headers.get('content-type')?.includes('json') ? r.json() : r.blob();
  let msg = `The server had a problem (${r.status}).`;
  try{ const d = (await r.json()).detail; if(typeof d === 'string') msg = d; }catch{}
  if(r.status === 401) msg += ' (You can sign in again in another tab, then retry here.)';
  throw Object.assign(new Error(msg), { status: r.status });
}

// Fills <nav class="pages"> and returns who is signed in.
export async function initPage(){
  let me;
  try{ me = await api('/api/me'); }
  catch(err){ if(err.status === 401) location.href = '/login'; throw err; }
  const pages = me.role === 'expert'
    ? [['capture','Capture'], ['review','Review'], ['users','Helpers'], ['clean','Clean']]
    : [['clean','Clean']];
  const nav = document.querySelector('nav.pages');
  nav.innerHTML = pages.map(([p, t]) =>
    `<a href="/${p}"${location.pathname === '/' + p ? ' class="on"' : ''}>${t}</a>`).join('')
    + `<span class="muted">${escapeHtml(me.name)}</span><button id="btnPin">Change PIN</button><button id="btnSignOut">Sign out</button>`;
  el('btnSignOut').onclick = async ()=>{ await api('/api/logout', { method:'POST' }); location.href = '/login'; };
  el('btnPin').onclick = changePin;
  return me;
}

function changePin(){
  if(!el('pinChange')) document.body.insertAdjacentHTML('beforeend', `
<dialog id="pinChange"><form id="pinForm">
  <h2>Change your PIN</h2>
  <label>Current PIN <input id="pcOld" type="password" inputmode="numeric" autocomplete="current-password" required></label>
  <label>New PIN (4 to 12 digits) <input id="pcNew" type="password" inputmode="numeric" autocomplete="new-password" pattern="[0-9]{4,12}" required></label>
  <label>New PIN again <input id="pcNew2" type="password" inputmode="numeric" autocomplete="new-password" required></label>
  <p class="status" id="pcStatus" role="alert"></p>
  <div class="actions"><button type="button" id="pcCancel">Cancel</button><button class="primary">Change PIN</button></div>
</form></dialog>`);
  const d = el('pinChange'), say = (m, k)=>{ el('pcStatus').textContent = m; el('pcStatus').className = 'status ' + (k || ''); };
  el('pinForm').reset(); say('');
  el('pcCancel').onclick = ()=>d.close();
  el('pinForm').onsubmit = async e=>{
    e.preventDefault();
    if(el('pcNew').value !== el('pcNew2').value){ say('The two new PINs are different.', 'err'); return; }
    const b = e.submitter; b.disabled = true;
    try{
      await api('/api/me/pin', { method:'POST', json:{ old: el('pcOld').value, new: el('pcNew').value } });
      el('pinForm').reset();
      say('PIN changed. Use the new one next time you sign in.', 'ok');
      setTimeout(()=>d.close(), 1800);
    }catch(err){ say(err.message, 'err'); }
    finally{ b.disabled = false; }
  };
  d.showModal();
}

/* ---------- masks ----------
   The server keeps only alpha: an opaque grey PNG. Opaque matters, because a
   canvas loses colour precision wherever alpha is partial. */
export function maskBlob(img){
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const ctx = cv.getContext('2d'), m = ctx.createImageData(img.width, img.height);
  for(let i = 0; i < m.data.length; i += 4){
    m.data[i] = m.data[i+1] = m.data[i+2] = img.data[i+3];
    m.data[i+3] = 255;
  }
  ctx.putImageData(m, 0, 0);
  return canvasToBlob(cv, 'image/png');
}

async function pixels(blob, w, h){
  const url = URL.createObjectURL(blob);
  try{
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(await loadImage(url), 0, 0);
    return ctx.getImageData(0, 0, w, h);
  } finally { URL.revokeObjectURL(url); }
}

// Original photo + mask -> cutout ImageData.
export async function composeCutout(original, mask, w, h){
  const [img, m] = await Promise.all([pixels(original, w, h), pixels(mask, w, h)]);
  for(let i = 0; i < img.data.length; i += 4) img.data[i+3] = m.data[i];
  return img;
}
