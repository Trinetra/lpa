// Opens a pose from the server in the editor, with autosave.
// Shared by the clean and review pages.
import { api, composeCutout, maskBlob } from './common.js';
import { openEditor, editStatus } from './editor.js';

let dirty = false;
window.addEventListener('beforeunload', e=>{ if(dirty){ e.preventDefault(); e.returnValue = ''; } });

// actions: [{label, primary, run(pose)}]. Edits are saved before run is called.
export async function editPose(id, { actions = [], onClose } = {}){
  // Pose first: if it changes while the images load, its rev is stale and the
  // first save is refused, rather than silently overwriting newer work.
  const pose = await api(`/api/poses/${id}`);
  const [original, mask, ai] = await Promise.all(
    ['original', 'mask', 'ai'].map(w=>api(`/api/poses/${id}/${w}.img`)));
  const { width, height } = pose;
  const shot = {
    ...pose,
    jpegUrl: URL.createObjectURL(original),
    cutout: await composeCutout(original, mask, width, height),
    baseline: await composeCutout(original, ai, width, height), // for Reset
  };

  let timer = null, chain = Promise.resolve(), closed = false;
  dirty = false;

  async function saveNow(){
    clearTimeout(timer);
    if(!dirty) return;
    dirty = false;
    editStatus('Saving…');
    try{
      const fd = new FormData();
      fd.append('rev', pose.rev);
      fd.append('mask', await maskBlob(shot.cutout), 'mask.png');
      pose.rev = (await api(`/api/poses/${id}/mask`, { method:'PUT', body: fd })).rev;
      if(!dirty) editStatus('Saved', 'ok');
    }catch(err){
      dirty = true;
      editStatus('Not saved: ' + err.message, 'err');
      // Connection, server or sign-in trouble can clear up; a conflict can't.
      if(!closed && (!err.status || err.status === 401 || err.status >= 500)) timer = setTimeout(()=>save().catch(()=>{}), 15000);
      throw err;
    }
  }
  const save = ()=>(chain = chain.catch(()=>{}).then(saveNow));

  function finish(){
    closed = true;
    dirty = false;
    clearTimeout(timer);
    URL.revokeObjectURL(shot.jpegUrl);
    onClose?.();
  }

  try{
    await openEditor(shot, {
      note: pose.note && `Note: ${pose.note}`,
      onChange(){
        dirty = true;
        editStatus('Unsaved changes');
        clearTimeout(timer);
        timer = setTimeout(()=>save().catch(()=>{}), 3000);
      },
      async beforeClose(){
        try{ await save(); }
        catch(err){
          if(!confirm(`Your latest changes could not be saved.\n${err.message}\n\nClose anyway and lose them?`)) return false;
        }
        finish();
      },
      actions: actions.map(a=>({ ...a, run: async ()=>{
        await save();
        if(await a.run(pose) === false) return false;
        finish();
      } })),
    });
  }catch(err){ URL.revokeObjectURL(shot.jpegUrl); throw err; }
}

export const act = (pose, action, note = '')=>
  api(`/api/poses/${pose.id}/${action}`, { method:'POST', json: { rev: pose.rev, note } });
