// The cutout editor, shared by the capture, clean and review pages.
import { el, loadImage, baseName } from './common.js';

document.body.insertAdjacentHTML('beforeend', `
<div id="editModal" class="hidden">
  <div class="backdrop">
    <div class="modal wide">
      <h2>Refine cutout — <span id="editTitle" style="font-family:var(--font-mono);font-size:.9rem;color:var(--gold);"></span> <span id="editStatus" class="status"></span></h2>
      <p id="editNote" class="note hidden"></p>
      <div class="edit-stage bg-checker" id="editStage"><canvas id="editCanvas"></canvas><div id="brushRing"></div></div>
      <div class="edit-tools">
        <button id="tRestore" class="toggle on">🖌 Restore</button>
        <button id="tErase" class="toggle">🧽 Erase</button>
        <button id="tWand" class="toggle" title="Magic wand (W) — click a region to select it">✨ Wand</button>
        <div class="sep"></div>
        <label>Size <input type="range" id="tSize" min="4" max="150" value="34"><span id="tSizeVal" class="muted" style="font-family:var(--font-mono);">34</span></label>
        <div id="wandTools" class="wand-tools hidden">
          <label>Tolerance <input type="range" id="tWandTol" min="4" max="120" value="28"><span id="tWandTolVal" class="muted" style="font-family:var(--font-mono);">28</span></label>
          <label style="cursor:pointer;" title="Select matching colour everywhere, not just the clicked patch"><input type="checkbox" id="tWandGlobal" style="width:auto;"> Everywhere</label>
          <span id="tWandInfo" class="muted" style="font-family:var(--font-mono);font-size:.8rem;"></span>
          <button id="tWandApply" disabled>Apply</button>
          <button id="tWandCancel" disabled>Cancel</button>
        </div>
        <div class="sep"></div>
        <label style="margin:0;">Backdrop</label>
        <div class="swatches">
          <button class="swatch sw-checker on" data-bg="checker" title="Checkerboard"></button>
          <button class="swatch sw-white" data-bg="white" title="White backdrop"></button>
          <button class="swatch sw-black" data-bg="black" title="Black backdrop"></button>
        </div>
        <div class="sep"></div>
        <button id="tZoomOut" title="Zoom out (-)">−</button>
        <span class="zoom-readout" id="tZoomVal">Fit</span>
        <button id="tZoomIn" title="Zoom in (+)">+</button>
        <button id="tZoomFit" title="Fit to window (0)">Fit</button>
        <div class="sep"></div>
        <label style="cursor:pointer;"><input type="checkbox" id="tShowOrig" style="width:auto;"> Show original</label>
        <div class="sep"></div>
        <button id="tUndo" disabled>↶ Undo</button>
        <button id="tReset">Reset to AI cutout</button>
        <button id="tRerun">Re-run AI</button>
      </div>
      <p class="edit-hint"><strong>Restore</strong> paints the original photo back in (brings back a cut-off hand). <strong>Erase</strong> makes pixels transparent (removes leftover background). <strong>Wand</strong> clicks a whole region at once — green tint = will come back, red = will be removed; drag Tolerance until the tint fits, then Apply.<br>The circle under the pointer is the brush — it is exactly the area a stroke covers, and it grows with the size slider and the zoom. Hold <span class="kbd">Alt</span> to swap restore/erase · <span class="kbd">W</span> wand · <span class="kbd">B</span> brush · <span class="kbd">Enter</span> apply · <span class="kbd">Esc</span> cancel · <span class="kbd">[</span> <span class="kbd">]</span> brush size · <span class="kbd">Ctrl</span>+<span class="kbd">Z</span> undo · <span class="kbd">scroll</span> or <span class="kbd">+</span>/<span class="kbd">−</span> zoom · <span class="kbd">0</span> fit · hold <span class="kbd">Space</span> or middle-drag to pan · on a tablet, two fingers zoom and pan</p>
      <div class="actions" id="editActions">
        <button id="btnEditClose">Close</button>
      </div>
    </div>
  </div>
</div>`);

/* ---------- editor ----------
   Two layers: the original JPEG underneath, the cutout's alpha on top.
   Restore paints alpha back to 255 (revealing the JPEG), erase paints it to 0.
   Only alpha is ever touched, so colour comes from the original pixels and
   repeated strokes can't degrade the image. */
const editCanvas = el('editCanvas');
const editStage = el('editStage');
let ectx = null, eshot = null, eorig = null;
let origData = null; // source JPEG pixels, read by Restore
let mode = 'restore', brush = 34, drawing = false, lastPt = null, altSwap = false;
// Declared here with the rest of the editor state: paint() reads wandMask, and
// a `let` further down the file would sit in the temporal dead zone.
let wandTol = 28, wandFeather = 2, wandSeed = null, wandActive = false, wandMask = null;
const undoStack = [];
// Tablets have far less memory to spare for full-frame copies.
const MAX_UNDO = matchMedia('(pointer: coarse)').matches ? 8 : 24;

/* ---- view transform (zoom + pan) ----
   The canvas keeps its natural pixel size and is scaled via CSS transform, so
   the pixel buffer is never resampled — brush maths stays in image space and
   only the pointer mapping has to account for the view. */
let zoom = 1, fitZoom = 1, panX = 0, panY = 0;
let panning = false, spaceHeld = false, panStart = null;

function applyView(){
  editCanvas.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  el('tZoomVal').textContent = Math.abs(zoom - fitZoom) < 0.001 ? 'Fit' : Math.round(zoom * 100) + '%';
  // Below 1:1 the browser's smoothing reads better; above it, show real pixels.
  editCanvas.style.imageRendering = zoom >= 1 ? 'pixelated' : 'auto';
  updateRing(); // ring diameter is brush*zoom, so it has to follow the view
}

function clampPan(){
  // Keep the image overlapping the stage so it can't be flung out of view.
  const r = editStage.getBoundingClientRect();
  const w = eshot.width * zoom, h = eshot.height * zoom;
  const margin = 40;
  panX = w <= r.width  ? (r.width  - w) / 2 : Math.min(margin, Math.max(r.width  - w - margin, panX));
  panY = h <= r.height ? (r.height - h) / 2 : Math.min(margin, Math.max(r.height - h - margin, panY));
}

function fitToStage(){
  const r = editStage.getBoundingClientRect();
  fitZoom = Math.min(r.width / eshot.width, r.height / eshot.height);
  zoom = fitZoom;
  clampPan();
  applyView();
}

// Zoom about a fixed screen point so the pixel under the cursor stays put.
function zoomAt(nextZoom, screenX, screenY){
  const r = editStage.getBoundingClientRect();
  const cx = screenX == null ? r.width / 2  : screenX - r.left;
  const cy = screenY == null ? r.height / 2 : screenY - r.top;
  const next = Math.min(16, Math.max(fitZoom * 0.9, nextZoom));
  const k = next / zoom;
  panX = cx - (cx - panX) * k;
  panY = cy - (cy - panY) * k;
  zoom = next;
  clampPan();
  applyView();
}

let hooks = {};

/* hooks (all optional):
     title, note          shown above the image
     actions              [{label, primary, run}] buttons beside Close
     onChange(shot)       after every edit
     beforeClose()        async; resolve false to keep the editor open
     onRerun(shot)        shows the Re-run AI button */
export async function openEditor(shot, h = {}){
  hooks = h;
  eshot = shot;
  el('tRerun').classList.toggle('hidden', !h.onRerun);
  el('editNote').textContent = h.note || '';
  el('editNote').classList.toggle('hidden', !h.note);
  editStatus('');
  document.querySelectorAll('#editActions .extra').forEach(b=>b.remove());
  for(const a of h.actions || []){
    const b = document.createElement('button');
    b.className = 'extra' + (a.primary ? ' primary' : '');
    b.textContent = a.label;
    b.onclick = async ()=>{
      setBusy(true);
      try{ if(await a.run() !== false) closeEditor(); }
      catch(err){ editStatus(err.message, 'err'); }
      finally{ setBusy(false); }
    };
    el('editActions').append(b);
  }
  el('editTitle').textContent = h.title || baseName(shot);

  eorig = await loadImage(shot.jpegUrl);
  editCanvas.width = shot.width;
  editCanvas.height = shot.height;
  ectx = editCanvas.getContext('2d', { willReadFrequently: true });

  // Restore reads the source pixels directly, so cache them once per open
  // rather than sampling the image on every stamp.
  const ocv = document.createElement('canvas');
  ocv.width = shot.width; ocv.height = shot.height;
  const octx = ocv.getContext('2d', { willReadFrequently: true });
  octx.drawImage(eorig, 0, 0);
  origData = octx.getImageData(0, 0, shot.width, shot.height);

  // A failed AI cutout still opens: start from fully transparent so she can
  // paint the dancer in by hand rather than losing the capture.
  if(!shot.cutout){
    shot.cutout = new ImageData(shot.width, shot.height);
    shot.baseline = new ImageData(shot.width, shot.height);
  }
  undoStack.length = 0;
  el('tUndo').disabled = true;
  el('tShowOrig').checked = false;
  // A mask is sized to the shot it came from; carrying one across would index
  // past the end of a smaller image.
  wandMask = null; wandSeed = null;
  setMode(mode); // resets wand UI, keeps her restore/erase choice
  paint();
  el('editModal').classList.remove('hidden');
  // The stage has no size until it is displayed, so fit after unhiding.
  fitToStage();
}

// Scratch canvas for compositing: putImageData ignores globalAlpha and clobbers
// whatever is underneath, so the cutout has to become a drawable image first.
const ghostCv = document.createElement('canvas');

function paint(){
  ectx.clearRect(0, 0, editCanvas.width, editCanvas.height);
  if(el('tShowOrig').checked){
    ectx.globalAlpha = 0.4;
    ectx.drawImage(eorig, 0, 0);
    ectx.globalAlpha = 1;
    ghostCv.width = eshot.width; ghostCv.height = eshot.height;
    ghostCv.getContext('2d').putImageData(eshot.cutout, 0, 0);
    ectx.drawImage(ghostCv, 0, 0); // cutout at full strength over a dimmed original
  } else {
    ectx.putImageData(eshot.cutout, 0, 0);
  }
  // The pending wand selection is an overlay on this canvas only — every other
  // paint() call site (undo, reset, backdrop, show-original) would otherwise
  // wipe it.
  if(wandMask) paintWandPreview();
}

function pushUndo(){
  undoStack.push(new ImageData(new Uint8ClampedArray(eshot.cutout.data), eshot.width, eshot.height));
  if(undoStack.length > MAX_UNDO) undoStack.shift(); // full frames are heavy; cap the depth
  el('tUndo').disabled = false;
}

// Map the pointer into image space by inverting the view transform. Using the
// canvas rect directly would work too, but reading it on every pointermove is a
// forced layout; the transform is already known here.
function ptFromEvent(e){
  const r = editStage.getBoundingClientRect();
  return {
    x: (e.clientX - r.left - panX) / zoom,
    y: (e.clientY - r.top  - panY) / zoom
  };
}

/* ---- brush cursor ----
   The arrow gives no clue where a stamp will land, so in brush mode the real
   cursor is hidden and this ring stands in for it. It is a DOM element, not
   canvas pixels: paint() would wipe it, and anything drawn into eshot.cutout
   could bake into an export.

   Diameter is brush * zoom because `brush` is in image space and stamp() uses
   it as a full diameter (r = brush/2) — so the ring is exactly the area a click
   affects, at any zoom. Position is kept in stage coordinates and re-applied on
   size/zoom changes, which is why the last pointer position is remembered. */
const brushRing = el('brushRing');
let ringAt = null; // last pointer position, in stage-relative px

function ringVisible(){
  // Wand has its own crosshair; panning shows the grab hand; a hidden modal or
  // no shot means there is nothing to point at.
  return !!eshot && !wandActive && !spaceHeld && !panning
    && !el('editModal').classList.contains('hidden');
}

function updateRing(){
  const on = ringVisible() && ringAt;
  editStage.classList.toggle('brush-cursor', !!on);
  if(!on){ brushRing.style.display = 'none'; return; }
  const d = Math.max(4, brush * zoom); // keep it visible when zoomed far out
  brushRing.style.display = 'block';
  brushRing.style.width = d + 'px';
  brushRing.style.height = d + 'px';
  brushRing.style.transform = `translate(${ringAt.x}px, ${ringAt.y}px) translate(-50%, -50%)`;
  // Erase is destructive, so tint the ring red — including while Alt is held,
  // which swaps the action without touching the mode buttons.
  brushRing.classList.toggle('erase', (mode === 'restore') === altSwap);
}

function ringFromEvent(e){
  const r = editStage.getBoundingClientRect();
  ringAt = { x: e.clientX - r.left, y: e.clientY - r.top };
  updateRing();
}

// pointermove on the canvas alone stops updating once the pointer crosses onto
// the stage margin, so track on the stage and hide only when leaving it.
editStage.addEventListener('pointermove', ringFromEvent);
editStage.addEventListener('pointerenter', ringFromEvent);
editStage.addEventListener('pointerleave', ()=>{ ringAt = null; updateRing(); });

// Stamp a soft-edged disc into the alpha channel. Restore copies alpha from the
// original (opaque everywhere), erase drives it to zero.
function stamp(cx, cy){
  const restore = (mode === 'restore') !== altSwap;
  const r = brush / 2;
  const soft = Math.max(1, r * 0.25); // feathered rim, avoids hard jagged edges
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(eshot.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(eshot.height - 1, Math.ceil(cy + r));
  const data = eshot.cutout.data;
  const src = origData.data;

  for(let y = y0; y <= y1; y++){
    for(let x = x0; x <= x1; x++){
      const d = Math.hypot(x - cx, y - cy);
      if(d > r) continue;
      const t = d > r - soft ? (r - d) / soft : 1; // 0..1 falloff at the rim
      const i = (y * eshot.width + x) * 4;
      if(restore){
        // Pull the original colour in as we raise alpha, otherwise erased
        // pixels would come back as transparent black.
        data[i]   = src[i];
        data[i+1] = src[i+1];
        data[i+2] = src[i+2];
        data[i+3] = Math.max(data[i+3], Math.round(255 * t));
      } else {
        data[i+3] = Math.min(data[i+3], Math.round(255 * (1 - t)));
      }
    }
  }
}

function strokeTo(pt){
  if(!lastPt){ stamp(pt.x, pt.y); lastPt = pt; return; }
  // Interpolate between events so fast drags don't leave gaps.
  const dist = Math.hypot(pt.x - lastPt.x, pt.y - lastPt.y);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, brush / 6)));
  for(let i = 1; i <= steps; i++){
    stamp(lastPt.x + (pt.x - lastPt.x) * (i/steps), lastPt.y + (pt.y - lastPt.y) * (i/steps));
  }
  lastPt = pt;
}

editCanvas.addEventListener('pointerdown', e=>{
  if(!eshot) return;
  if(spaceHeld || e.button === 1) return; // let the stage pan instead
  if(wandActive){
    // A wand click only previews; nothing is committed until Apply, so there is
    // no undo push here.
    wandSeed = ptFromEvent(e);
    runWand(wandSeed);
    return;
  }
  editCanvas.setPointerCapture(e.pointerId);
  pushUndo();
  drawing = true;
  lastPt = null;
  strokeTo(ptFromEvent(e));
  paint();
});
editCanvas.addEventListener('pointermove', e=>{
  if(!drawing) return;
  strokeTo(ptFromEvent(e));
  paint();
});
['pointerup','pointercancel','pointerleave'].forEach(ev=>editCanvas.addEventListener(ev, async ()=>{
  if(!drawing) return;
  drawing = false;
  lastPt = null;
  hooks.onChange?.(eshot);
}));

function setMode(m){
  // Restore/erase is the *action*; wand vs brush is how the region is chosen.
  // Switching between brush and wand must not silently flip which one is armed,
  // so the wand remembers the last restore/erase choice.
  if(m === 'wand'){
    wandActive = true;
  } else {
    wandActive = false;
    mode = m;
    clearWand();
  }
  el('tRestore').classList.toggle('on', mode === 'restore');
  el('tErase').classList.toggle('on', mode === 'erase');
  el('tWand').classList.toggle('on', wandActive);
  el('wandTools').classList.toggle('hidden', !wandActive);
  updateRing(); // brush mode hides the real cursor; wand needs it back
  // A live preview is tinted by mode, so re-run it if the mode changed under it.
  if(wandActive && wandSeed) runWand(wandSeed);
}
el('tRestore').addEventListener('click', ()=>setMode('restore'));
el('tErase').addEventListener('click', ()=>setMode('erase'));
el('tSize').addEventListener('input', e=>{ brush = Number(e.target.value); el('tSizeVal').textContent = brush; updateRing(); });

/* ---- magic wand ----
   Click a region, flood-fill outward from that pixel while the colour stays
   within tolerance OF THE SEED. Comparing against the seed rather than each
   neighbour is what makes it stop at an edge: neighbour-comparison lets a
   smooth gradient (a lit backdrop, a shadow falloff) walk the fill across the
   whole frame one tiny step at a time. */

// Returns a Uint8Array mask, 1 = selected. Scanline flood fill: walk each row
// as far as it will go, then push only the rows above/below. Roughly an order
// of magnitude fewer stack pushes than per-pixel 4-way at 1080p.
function wandSelect(img, seedX, seedY, tol, global){
  const { data, width: w, height: h } = img;
  const mask = new Uint8Array(w * h);
  seedX = Math.round(seedX); seedY = Math.round(seedY);
  if(seedX < 0 || seedY < 0 || seedX >= w || seedY >= h) return mask;

  const si = (seedY * w + seedX) * 4;
  const sr = data[si], sg = data[si+1], sb = data[si+2];
  // Compare in squared distance to avoid a sqrt per pixel.
  const tol2 = tol * tol * 3;

  const near = i => {
    const dr = data[i] - sr, dg = data[i+1] - sg, db = data[i+2] - sb;
    return dr*dr + dg*dg + db*db <= tol2;
  };

  if(global){
    // Ignore contiguity: every pixel matching the seed colour, anywhere.
    for(let p = 0; p < w * h; p++) if(near(p * 4)) mask[p] = 1;
    return mask;
  }

  const stack = [seedX, seedY];
  while(stack.length){
    const y = stack.pop(), x = stack.pop();
    let p = y * w + x;
    if(mask[p] || !near(p * 4)) continue;

    let xl = x;
    while(xl > 0 && !mask[p-1] && near((p-1) * 4)){ xl--; p--; }
    let xr = x;
    let pr = y * w + x;
    while(xr < w - 1 && !mask[pr+1] && near((pr+1) * 4)){ xr++; pr++; }

    for(let i = xl; i <= xr; i++) mask[y * w + i] = 1;

    // Only seed the neighbouring rows where they are actually unfilled.
    for(const ny of [y - 1, y + 1]){
      if(ny < 0 || ny >= h) continue;
      let run = false;
      for(let i = xl; i <= xr; i++){
        const np = ny * w + i;
        const ok = !mask[np] && near(np * 4);
        if(ok && !run){ stack.push(i, ny); run = true; }
        else if(!ok) run = false;
      }
    }
  }
  return mask;
}

// Soften the mask edge so wand strokes blend like the brush does. Box-blurs the
// binary mask; interior stays solid, the boundary becomes a short ramp.
function featherMask(mask, w, h, radius){
  if(radius < 1) return Uint8Array.from(mask, v => v ? 255 : 0);
  const out = new Uint8Array(w * h);
  const tmp = new Float32Array(w * h);
  const span = radius * 2 + 1;
  // Horizontal pass.
  for(let y = 0; y < h; y++){
    let sum = 0;
    for(let x = -radius; x <= radius; x++) sum += mask[y * w + Math.min(w-1, Math.max(0, x))];
    for(let x = 0; x < w; x++){
      tmp[y * w + x] = sum / span;
      sum -= mask[y * w + Math.min(w-1, Math.max(0, x - radius))];
      sum += mask[y * w + Math.min(w-1, Math.max(0, x + radius + 1))];
    }
  }
  // Vertical pass.
  for(let x = 0; x < w; x++){
    let sum = 0;
    for(let y = -radius; y <= radius; y++) sum += tmp[Math.min(h-1, Math.max(0, y)) * w + x];
    for(let y = 0; y < h; y++){
      out[y * w + x] = Math.round(Math.min(1, sum / span) * 255);
      sum -= tmp[Math.min(h-1, Math.max(0, y - radius)) * w + x];
      sum += tmp[Math.min(h-1, Math.max(0, y + radius + 1)) * w + x];
    }
  }
  return out;
}

// Apply a wand mask to the cutout's alpha, same rules as the brush: restore
// pulls the original colour in with the alpha, erase drives alpha down.
function applyWand(mask){
  const data = eshot.cutout.data;
  const src = origData.data;
  const restore = (mode === 'restore') !== altSwap;
  for(let p = 0; p < mask.length; p++){
    const a = mask[p];
    if(!a) continue;
    const i = p * 4;
    if(restore){
      data[i]   = src[i];
      data[i+1] = src[i+1];
      data[i+2] = src[i+2];
      data[i+3] = Math.max(data[i+3], a);
    } else {
      data[i+3] = Math.min(data[i+3], 255 - a);
    }
  }
}

// Preview the pending selection as a tinted overlay so she can judge the
// tolerance before committing. Drawn on top of paint()'s output; never touches
// eshot.cutout, so nothing here can reach the export.
function paintWandPreview(){
  if(!wandMask) return;
  const ov = ectx.createImageData(eshot.width, eshot.height);
  const od = ov.data;
  const restore = (mode === 'restore') !== altSwap;
  for(let p = 0; p < wandMask.length; p++){
    const a = wandMask[p];
    if(!a) continue;
    const i = p * 4;
    // Green = will be brought back, red = will be removed.
    od[i]   = restore ? 60 : 255;
    od[i+1] = restore ? 220 : 60;
    od[i+2] = 90;
    od[i+3] = Math.round(a * 0.5);
  }
  wandCv.width = eshot.width; wandCv.height = eshot.height;
  wandCv.getContext('2d').putImageData(ov, 0, 0);
  ectx.drawImage(wandCv, 0, 0);
}
const wandCv = document.createElement('canvas');

function clearWand(){
  wandMask = null;
  el('tWandApply').disabled = true;
  el('tWandCancel').disabled = true;
  if(eshot) paint();
}

function runWand(pt){
  wandMask = featherMask(
    wandSelect(origData, pt.x, pt.y, wandTol, el('tWandGlobal').checked),
    eshot.width, eshot.height, wandFeather
  );
  let n = 0;
  for(let i = 0; i < wandMask.length; i++) if(wandMask[i] > 127) n++;
  el('tWandInfo').textContent = n ? Math.round(n / 1000) + 'k px' : 'nothing';
  el('tWandApply').disabled = !n;
  el('tWandCancel').disabled = false;
  paint(); // paint() draws the overlay itself once wandMask is set
}

el('tWand').addEventListener('click', ()=>setMode('wand'));
el('tWandTol').addEventListener('input', e=>{
  wandTol = Number(e.target.value);
  el('tWandTolVal').textContent = wandTol;
  // Live re-run at the last seed so the slider is a dial, not a guess.
  if(wandSeed) runWand(wandSeed);
});
el('tWandGlobal').addEventListener('change', ()=>{ if(wandSeed) runWand(wandSeed); });
el('tWandApply').addEventListener('click', async ()=>{
  if(!wandMask) return;
  pushUndo();
  applyWand(wandMask);
  clearWand();
  hooks.onChange?.(eshot);
});
el('tWandCancel').addEventListener('click', clearWand);

/* ---- backdrop ---- */
// Swapping the stage background only; the cutout's own pixels are never touched,
// so the white backdrop is a viewing aid and never bakes into the export.
document.querySelectorAll('[data-bg]').forEach(b=>b.addEventListener('click', ()=>{
  editStage.classList.remove('bg-checker','bg-white','bg-black');
  editStage.classList.add('bg-' + b.dataset.bg);
  document.querySelectorAll('[data-bg]').forEach(x=>x.classList.toggle('on', x === b));
}));

/* ---- zoom + pan ---- */
el('tZoomIn').addEventListener('click', ()=>zoomAt(zoom * 1.4, null, null));
el('tZoomOut').addEventListener('click', ()=>zoomAt(zoom / 1.4, null, null));
el('tZoomFit').addEventListener('click', ()=>fitToStage());

editStage.addEventListener('wheel', e=>{
  if(!eshot) return;
  e.preventDefault();
  zoomAt(zoom * (e.deltaY < 0 ? 1.15 : 1/1.15), e.clientX, e.clientY);
}, { passive:false });

// Middle-drag, or Space+drag, pans. Both leave the left button free to paint.
editStage.addEventListener('pointerdown', e=>{
  if(!eshot) return;
  if(e.button === 1 || spaceHeld){
    e.preventDefault();
    panning = true;
    panStart = { x:e.clientX - panX, y:e.clientY - panY };
    editStage.classList.add('grabbing');
    editStage.setPointerCapture(e.pointerId);
    updateRing(); // hide the brush ring while the grab hand is showing
  }
});
editStage.addEventListener('pointermove', e=>{
  if(!panning) return;
  panX = e.clientX - panStart.x;
  panY = e.clientY - panStart.y;
  clampPan();
  applyView();
});
['pointerup','pointercancel'].forEach(ev=>editStage.addEventListener(ev, ()=>{
  panning = false;
  editStage.classList.remove('grabbing');
  updateRing();
}));
el('tShowOrig').addEventListener('change', paint);
el('tUndo').addEventListener('click', async ()=>{
  if(!undoStack.length) return;
  eshot.cutout = undoStack.pop();
  el('tUndo').disabled = !undoStack.length;
  paint();
  hooks.onChange?.(eshot);
});
el('tReset').addEventListener('click', async ()=>{
  if(!eshot?.baseline) return;
  pushUndo();
  eshot.cutout = new ImageData(new Uint8ClampedArray(eshot.baseline.data), eshot.width, eshot.height);
  paint();
  hooks.onChange?.(eshot);
});
el('tRerun').addEventListener('click', async ()=>{
  if(!eshot) return;
  const shot = eshot;
  const rerun = hooks.onRerun;
  closeEditor();
  rerun(shot);
});

let busy = false;
function setBusy(on){ busy = on; el('editModal').inert = on; }
export function editStatus(msg, kind){
  el('editStatus').textContent = msg;
  el('editStatus').className = 'status' + (kind ? ' ' + kind : '');
}

async function requestClose(){
  if(busy) return;
  if(hooks.beforeClose){
    setBusy(true);
    try{ if(await hooks.beforeClose() === false) return; }
    finally{ setBusy(false); }
  }
  closeEditor();
}

export function closeEditor(){
  el('editModal').classList.add('hidden');
  wandMask = null; wandSeed = null;
  el('tWandApply').disabled = true;
  el('tWandCancel').disabled = true;
  eshot = null; eorig = null; origData = null;
  undoStack.length = 0;
  touches.clear(); pinch = null;
  ringAt = null; updateRing(); // else `brush-cursor` (cursor:none) sticks on the stage
}
el('btnEditClose').addEventListener('click', requestClose);

document.addEventListener('keydown', e=>{
  if(busy || el('editModal').classList.contains('hidden')) return;
  // Escape backs out of the pending selection first; only a second press,
  // with nothing pending, closes the editor.
  if(e.code === 'Escape'){ e.preventDefault(); if(wandMask) clearWand(); else requestClose(); }
  else if(e.code === 'BracketLeft'){ e.preventDefault(); el('tSize').value = brush = Math.max(4, brush - 6); el('tSizeVal').textContent = brush; updateRing(); }
  else if(e.code === 'BracketRight'){ e.preventDefault(); el('tSize').value = brush = Math.min(150, brush + 6); el('tSizeVal').textContent = brush; updateRing(); }
  else if((e.ctrlKey||e.metaKey) && e.code === 'KeyZ'){ e.preventDefault(); el('tUndo').click(); }
  else if(e.code === 'KeyW'){ e.preventDefault(); setMode('wand'); }
  else if(e.code === 'KeyB'){ e.preventDefault(); setMode(mode); } // back to the brush, same action
  else if(e.code === 'Enter' && wandMask){ e.preventDefault(); el('tWandApply').click(); }
  else if(e.code === 'Equal' || e.code === 'NumpadAdd'){ e.preventDefault(); zoomAt(zoom * 1.4, null, null); }
  else if(e.code === 'Minus' || e.code === 'NumpadSubtract'){ e.preventDefault(); zoomAt(zoom / 1.4, null, null); }
  else if(e.code === 'Digit0' || e.code === 'Numpad0'){ e.preventDefault(); fitToStage(); }
  else if(e.code === 'Space'){ e.preventDefault(); spaceHeld = true; editStage.classList.add('panning'); updateRing(); }
  else if(e.key === 'Alt'){ altSwap = true; updateRing(); } // ring re-tints for the swapped action
});
document.addEventListener('keyup', e=>{
  if(e.key === 'Alt'){ altSwap = false; updateRing(); }
  if(e.code === 'Space'){ spaceHeld = false; editStage.classList.remove('panning'); updateRing(); }
});

/* ---------- touch ----------
   One finger paints, two fingers zoom and pan. Once a stylus has been used,
   fingers only move the view, so a resting palm can't paint. These listeners run
   in the capture phase, ahead of the canvas's own handlers. */
const touches = new Map();   // pointerId -> client position
let pinch = null;            // last centre and spread; non-null while gesturing
let penSeen = false, seedBefore = null;

function spread(){
  const p = [...touches.values()];
  const x = p.reduce((s, t)=>s + t.x, 0) / p.length, y = p.reduce((s, t)=>s + t.y, 0) / p.length;
  return { x, y, d: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 };
}

editStage.addEventListener('pointerdown', e=>{
  if(!eshot) return;
  if(e.pointerType === 'pen') penSeen = true;
  if(e.pointerType !== 'touch') return;
  if(drawing && penSeen){ e.stopPropagation(); return; }   // a palm, mid-stroke
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if(touches.size === 1 && !penSeen){ seedBefore = wandSeed; return; }
  e.stopPropagation();
  if(drawing){
    // The first finger already dabbed some paint; it was a pinch, so take it back.
    drawing = false; lastPt = null;
    eshot.cutout = undoStack.pop();
    el('tUndo').disabled = !undoStack.length;
    paint();
  } else if(wandActive && !pinch && !penSeen){
    wandSeed = seedBefore;
    if(wandSeed) runWand(wandSeed); else clearWand();
  }
  pinch = spread();
  ringAt = null; updateRing();
}, true);

editStage.addEventListener('pointermove', e=>{
  if(!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if(!pinch) return;
  e.stopPropagation();
  const now = spread();
  if(now.d && pinch.d) zoomAt(zoom * now.d / pinch.d, now.x, now.y);
  panX += now.x - pinch.x;
  panY += now.y - pinch.y;
  clampPan();
  applyView();
  pinch = now;
}, true);

['pointerup','pointercancel'].forEach(ev=>editStage.addEventListener(ev, e=>{
  if(!touches.delete(e.pointerId)) return;
  if(pinch) pinch = touches.size ? spread() : null;
}, true));

// Rotating a tablet changes the stage size.
window.addEventListener('resize', ()=>{ if(eshot) fitToStage(); });
