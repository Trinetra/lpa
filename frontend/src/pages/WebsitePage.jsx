import React, { useEffect, useRef, useState } from "react";
import { api, formatApiErrorDetail } from "@/lib/api";
import { toast } from "sonner";
import { ArrowUp, ArrowDown, Trash2, Plus, ExternalLink, Upload, Eye, EyeOff, X, Star, FileText, Wand2 } from "lucide-react";

// Edits the Works, Watch, Gallery and Press sections of www.pravaahacfm.com. Each tab
// edits a local copy and saves the whole list; the backend re-renders that
// section of the static site immediately.
const SITE = "https://www.pravaahacfm.com";
const inputCls = "w-full bg-transparent border border-white/10 rounded px-3 py-2 text-sm";
const ytLink = (id) => (id ? `https://youtu.be/${id}` : "");

const move = (list, i, d) => {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
};

function RowControls({ i, count, onMove, onRemove, testid }) {
  return (
    <div className="flex gap-1 shrink-0">
      <button type="button" className="btn-ghost p-2" onClick={() => onMove(i, -1)} disabled={i === 0} title="Move up"
        data-testid={`${testid}-up-${i}`}><ArrowUp size={14} /></button>
      <button type="button" className="btn-ghost p-2" onClick={() => onMove(i, 1)} disabled={i === count - 1} title="Move down"
        data-testid={`${testid}-down-${i}`}><ArrowDown size={14} /></button>
      <button type="button" className="btn-ghost p-2" style={{ color: "var(--error)" }} onClick={() => onRemove(i)} title="Remove"
        data-testid={`${testid}-remove-${i}`}><Trash2 size={14} /></button>
    </div>
  );
}

// Label above, optional one-line hint below — placeholders alone vanish once
// she starts typing, which left the video fields unexplained on her phone.
function Field({ label, hint, children, className = "" }) {
  return (
    <label className={`block space-y-1 ${className}`}>
      <span className="uppercase-label">{label}</span>
      {children}
      {hint && <span className="block text-xs" style={{ color: "var(--text-muted)" }}>{hint}</span>}
    </label>
  );
}

const LINK_HINT = "On YouTube, tap Share → Copy link, then paste it here.";
const PHOTO_DESC_HINT = "Optional. Not shown on the website — it's read by Google and by screen readers for blind visitors.";

function SaveBar({ dirty, saving, onSave, testid }) {
  return (
    <div className="flex items-center gap-3">
      <button type="button" className="btn-pill" onClick={onSave} disabled={!dirty || saving} data-testid={testid}>
        {saving ? "Saving…" : "Save to website"}
      </button>
      {dirty && <span className="text-xs" style={{ color: "var(--text-muted)" }}>Unsaved changes</span>}
    </div>
  );
}

function useSaver(endpoint, toPayload, onSaved) {
  const [saving, setSaving] = useState(false);
  const save = async (list) => {
    setSaving(true);
    try {
      const r = await api.put(endpoint, toPayload(list));
      onSaved(r.data);
      toast.success("Website updated");
    } catch (e) {
      toast.error(formatApiErrorDetail(e?.response?.data?.detail) || "Couldn't save");
    } finally {
      setSaving(false);
    }
  };
  return [saving, save];
}

function ProductionsTab({ initial, onSaved }) {
  const [list, setList] = useState(() => initial.map((p) => ({ ...p, video: ytLink(p.video_id) })));
  const [dirty, setDirty] = useState(false);
  const update = (next) => { setList(next); setDirty(true); };
  const set = (i, k, v) => update(list.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  const [saving, save] = useSaver(
    "/website/productions",
    (l) => l.map(({ id, show_on_website, year, title, subtitle, description, video, video_label }) => ({ id, show_on_website, year: year || "", title, subtitle, description, video, video_label })),
    (data) => { onSaved(data); setDirty(false); },
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-3">
        <button type="button" className="btn-ghost text-sm flex items-center gap-1" data-testid="add-production"
          onClick={() => update([{ year: String(new Date().getFullYear()), title: "", subtitle: "", description: "", video: "", video_label: "", show_on_website: true }, ...list])}>
          <Plus size={14} /> Add production
        </button>
        <SaveBar dirty={dirty} saving={saving} onSave={() => save(list)} testid="save-productions" />
      </div>
      <p className="text-xs" style={{ color: "var(--text-muted)" }}>Shown on the website in this order — newest first. Hidden productions stay in the Library.</p>
      <div className="surface">
        {list.map((p, i) => (
          <div key={i} className="px-4 sm:px-6 py-5 space-y-3" style={{ borderTop: i ? "1px solid var(--border)" : "none" }} data-testid={`production-${i}`}>
            <div className="flex justify-between items-center gap-2">
              <span className="font-serif-display text-lg truncate" style={{ opacity: p.show_on_website ? 1 : 0.5 }}>{p.title || "New production"}</span>
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" className="btn-ghost text-xs flex items-center gap-1 px-3 py-2" data-testid={`production-hide-${i}`}
                  onClick={() => set(i, "show_on_website", !p.show_on_website)}
                  title={p.show_on_website ? "Hide from the website (keeps it in the app)" : "Show on the website"}>
                  {p.show_on_website ? <><EyeOff size={14} /> Hide</> : <><Eye size={14} /> Show</>}
                </button>
                <RowControls i={i} count={list.length} testid="production" onMove={(a, d) => update(move(list, a, d))}
                  onRemove={(a) => window.confirm(`Delete "${list[a].title || "this production"}"? (Use Hide instead to keep it in the app.)`) && update(list.filter((_, j) => j !== a))} />
              </div>
            </div>
            {!p.show_on_website && <span className="uppercase-label" style={{ color: "var(--text-muted)" }}>Hidden from website</span>}
            <div className="grid grid-cols-1 sm:grid-cols-[110px_1fr] gap-3">
              <Field label="Year"><input className={inputCls} value={p.year || ""} placeholder="2026" onChange={(e) => set(i, "year", e.target.value)} /></Field>
              <Field label="Title"><input className={inputCls} value={p.title || ""} placeholder="e.g. Rāvaṇa" onChange={(e) => set(i, "title", e.target.value)} /></Field>
            </div>
            <Field label="Subtitle" hint="Optional — shown after the title, e.g. “the dot that moved”.">
              <input className={inputCls} value={p.subtitle || ""} onChange={(e) => set(i, "subtitle", e.target.value)} />
            </Field>
            <Field label="Description" hint="Optional — one or two sentences.">
              <textarea className={inputCls} rows={2} value={p.description || ""} onChange={(e) => set(i, "description", e.target.value)} />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_180px] gap-3">
              <Field label="YouTube link" hint={`Optional. ${LINK_HINT}`}>
                <input className={inputCls} value={p.video || ""} placeholder="https://youtu.be/…" onChange={(e) => set(i, "video", e.target.value)} />
              </Field>
              <Field label="Link text" hint="Default: Watch excerpt">
                <input className={inputCls} value={p.video_label || ""} placeholder="Watch excerpt" onChange={(e) => set(i, "video_label", e.target.value)} />
              </Field>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function VideosTab({ initial, onSaved }) {
  const [list, setList] = useState(() => initial.map((v) => ({ video: ytLink(v.video_id), title: v.title })));
  const [dirty, setDirty] = useState(false);
  const update = (next) => { setList(next); setDirty(true); };
  const set = (i, k, v) => update(list.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const [saving, save] = useSaver("/website/videos", (l) => l, (data) => { onSaved(data); setDirty(false); });
  const thumb = (v) => {
    const m = (v || "").match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})|^([A-Za-z0-9_-]{11})$/);
    const id = m && (m[1] || m[2]);
    return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-3">
        <button type="button" className="btn-ghost text-sm flex items-center gap-1" data-testid="add-video"
          onClick={() => update([{ video: "", title: "" }, ...list])}>
          <Plus size={14} /> Add video
        </button>
        <SaveBar dirty={dirty} saving={saving} onSave={() => save(list)} testid="save-videos" />
      </div>
      <div className="surface">
        {list.map((v, i) => (
          <div key={i} className="px-4 sm:px-6 py-5 space-y-3" style={{ borderTop: i ? "1px solid var(--border)" : "none" }} data-testid={`video-${i}`}>
            <div className="flex justify-between items-center gap-3">
              <div className="shrink-0 rounded overflow-hidden" style={{ width: 128, height: 72, background: "#000" }}>
                {thumb(v.video) && <img src={thumb(v.video)} alt="" style={{ width: 128, height: 72, objectFit: "cover" }} />}
              </div>
              <RowControls i={i} count={list.length} testid="video" onMove={(a, d) => update(move(list, a, d))}
                onRemove={(a) => update(list.filter((_, j) => j !== a))} />
            </div>
            <Field label="YouTube link" hint={LINK_HINT}>
              <input className={inputCls} value={v.video} placeholder="https://youtu.be/…" onChange={(e) => set(i, "video", e.target.value)} />
            </Field>
            <Field label="Title" hint="Shown under the video on the website, e.g. “Rāvaṇa — the dot that moved”.">
              <input className={inputCls} value={v.title} onChange={(e) => set(i, "title", e.target.value)} />
            </Field>
          </div>
        ))}
      </div>
    </div>
  );
}

function GalleryTab({ initial, onSaved }) {
  const [list, setList] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(0);
  const fileRef = useRef(null);
  const update = (next) => { setList(next); setDirty(true); };
  const [saving, save] = useSaver("/website/gallery", (l) => l, (data) => { onSaved(data); setList(data.gallery); setDirty(false); });

  const upload = async (files) => {
    if (dirty && !window.confirm("Uploading saves the gallery — your unsaved reordering/edits will be saved too. Continue?")) return;
    if (dirty) await save(list);
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append("file", file);
        const r = await api.post("/website/gallery", form, { headers: { "Content-Type": "multipart/form-data" } });
        onSaved(r.data);
        setList(r.data.gallery);
        toast.success(`Added ${file.name}`);
      } catch (e) {
        toast.error(formatApiErrorDetail(e?.response?.data?.detail) || `Couldn't upload ${file.name}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-3">
        <label className="btn-ghost text-sm flex items-center gap-1 cursor-pointer" data-testid="upload-photo">
          <Upload size={14} /> {uploading ? `Uploading ${uploading}…` : "Add photos"}
          <input ref={fileRef} type="file" accept="image/*" multiple hidden disabled={!!uploading}
            onChange={(e) => e.target.files.length && upload([...e.target.files])} />
        </label>
        <SaveBar dirty={dirty} saving={saving} onSave={() => save(list)} testid="save-gallery" />
      </div>
      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
        New photos are added at the end and go live straight away. Reorder with the arrows, or Hide a photo to take it off the website without deleting it — then Save.
      </p>
      <div className="surface">
        {list.map((p, i) => (
          <div key={p.src} className="px-4 sm:px-6 py-4 flex gap-3 items-start" style={{ borderTop: i ? "1px solid var(--border)" : "none" }} data-testid={`photo-${i}`}>
            <img src={`${SITE}/${p.src_sm}`} alt="" className="shrink-0 rounded" style={{ width: 72, height: 90, objectFit: "cover", opacity: p.hidden ? 0.35 : 1 }} />
            <div className="flex-1 min-w-0 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <RowControls i={i} count={list.length} testid="photo" onMove={(a, d) => update(move(list, a, d))}
                  onRemove={(a) => window.confirm("Delete this photo? (Use Hide instead to keep it for later.)") && update(list.filter((_, j) => j !== a))} />
                <button type="button" className="btn-ghost text-xs flex items-center gap-1 px-3 py-2" data-testid={`photo-hide-${i}`}
                  onClick={() => update(list.map((x, j) => (j === i ? { ...x, hidden: !x.hidden } : x)))}
                  title={p.hidden ? "Show on the website" : "Hide from the website (keeps the photo)"}>
                  {p.hidden ? <><Eye size={14} /> Show</> : <><EyeOff size={14} /> Hide</>}
                </button>
                {p.hidden && <span className="uppercase-label" style={{ color: "var(--text-muted)" }}>Hidden from website</span>}
              </div>
              <Field label="Hidden description" hint={PHOTO_DESC_HINT}>
                <input className={inputCls} value={p.alt || ""} placeholder="e.g. Lakshmi in a red and black costume, arms raised"
                  onChange={(e) => update(list.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)))} />
              </Field>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const fmtDay = (iso) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const ytId = (v) => {
  const m = (v || "").match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})|^([A-Za-z0-9_-]{11})$/);
  return m && (m[1] || m[2]);
};

// One past event: details, photos, videos, publish switch. A new entry must be
// saved once before photos can be uploaded (uploads attach to a saved entry).
function ArchiveEditor({ entry, onDone, onChanged }) {
  const [e, setE] = useState(() => ({
    ...entry,
    videos: (entry.videos || []).map((v) => ({ video: ytLink(v.video_id), title: v.title })),
    instagram: entry.instagram || [],
    photos: entry.photos || [],
  }));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(0);
  const set = (k, v) => setE((x) => ({ ...x, [k]: v }));

  const payload = () => ({
    title: e.title, date: e.date, end_date: e.end_date || null, city: e.city, venue: e.venue,
    description: e.description, published: !!e.published, videos: e.videos, instagram: e.instagram, photos: e.photos,
    source_type: e.source_type || null, source_id: e.source_id || null,
  });

  const save = async () => {
    setSaving(true);
    try {
      const r = e.id ? await api.put(`/website/archive/${e.id}`, payload()) : await api.post("/website/archive", payload());
      toast.success(e.published ? "Saved — live on the website" : "Saved (not shown on the website yet)");
      onChanged();
      if (e.id) onDone(); else setE((x) => ({ ...x, id: r.data.id }));
    } catch (err) {
      toast.error(formatApiErrorDetail(err?.response?.data?.detail) || "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  const upload = async (files) => {
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append("file", file);
        const r = await api.post(`/website/archive/${e.id}/photos`, form, { headers: { "Content-Type": "multipart/form-data" } });
        setE((x) => ({ ...x, photos: r.data.photos }));
        onChanged();
      } catch (err) {
        toast.error(formatApiErrorDetail(err?.response?.data?.detail) || `Couldn't upload ${file.name}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete "${e.title}" and its photos?`)) return;
    try {
      await api.delete(`/website/archive/${e.id}`);
      toast.success("Deleted");
      onChanged();
      onDone();
    } catch (err) {
      toast.error(formatApiErrorDetail(err?.response?.data?.detail) || "Couldn't delete");
    }
  };

  return (
    <div className="px-6 py-5 space-y-3" data-testid="archive-editor">
      <Field label="Title"><input className={inputCls} value={e.title || ""} placeholder="e.g. Rāvaṇa — Nehru Centre, London" onChange={(x) => set("title", x.target.value)} /></Field>
      <div className="flex gap-2 flex-wrap">
        <label className="text-xs" style={{ color: "var(--text-muted)" }}>Date
          <input type="date" className={inputCls} value={e.date || ""} onChange={(x) => set("date", x.target.value)} /></label>
        <label className="text-xs" style={{ color: "var(--text-muted)" }}>End date (optional)
          <input type="date" className={inputCls} value={e.end_date || ""} onChange={(x) => set("end_date", x.target.value)} /></label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Venue"><input className={inputCls} value={e.venue || ""} onChange={(x) => set("venue", x.target.value)} /></Field>
        <Field label="City"><input className={inputCls} value={e.city || ""} onChange={(x) => set("city", x.target.value)} /></Field>
      </div>
      <Field label="About the event" hint="A few lines for the website — what was performed, who you danced with, how it went.">
        <textarea className={inputCls} rows={4} value={e.description || ""} onChange={(x) => set("description", x.target.value)} />
      </Field>

      <div className="uppercase-label pt-2">Videos</div>
      {e.videos.map((v, i) => (
        <div key={i} className="space-y-3 rounded p-3" style={{ border: "1px solid var(--border)" }}>
          <div className="flex justify-between items-center gap-3">
            <div className="shrink-0 rounded overflow-hidden" style={{ width: 96, height: 54, background: "#000" }}>
              {ytId(v.video) && <img src={`https://i.ytimg.com/vi/${ytId(v.video)}/mqdefault.jpg`} alt="" style={{ width: 96, height: 54, objectFit: "cover" }} />}
            </div>
            <RowControls i={i} count={e.videos.length} testid="archive-video" onMove={(a, d) => set("videos", move(e.videos, a, d))}
              onRemove={(a) => set("videos", e.videos.filter((_, j) => j !== a))} />
          </div>
          <Field label="YouTube link" hint={LINK_HINT}>
            <input className={inputCls} value={v.video} placeholder="https://youtu.be/…" onChange={(x) => set("videos", e.videos.map((y, j) => (j === i ? { ...y, video: x.target.value } : y)))} />
          </Field>
          <Field label="Title" hint="Shown under the video on the website.">
            <input className={inputCls} value={v.title} onChange={(x) => set("videos", e.videos.map((y, j) => (j === i ? { ...y, title: x.target.value } : y)))} />
          </Field>
        </div>
      ))}
      <button type="button" className="btn-ghost text-xs flex items-center gap-1" onClick={() => set("videos", [...e.videos, { video: "", title: "" }])}>
        <Plus size={12} /> Add video
      </button>

      <div className="uppercase-label pt-2">Instagram posts</div>
      {e.instagram.map((u, i) => (
        <div key={i} className="space-y-2 rounded p-3" style={{ border: "1px solid var(--border)" }}>
          <div className="flex justify-end">
            <RowControls i={i} count={e.instagram.length} testid="archive-insta" onMove={(a, d) => set("instagram", move(e.instagram, a, d))}
              onRemove={(a) => set("instagram", e.instagram.filter((_, j) => j !== a))} />
          </div>
          <Field label="Instagram link" hint="In Instagram, tap ⋯ or the share arrow → Copy link, then paste it here. Posts and reels both work; it must be a public post.">
            <input className={inputCls} value={u} placeholder="https://www.instagram.com/p/…"
              onChange={(x) => set("instagram", e.instagram.map((y, j) => (j === i ? x.target.value : y)))} />
          </Field>
        </div>
      ))}
      <button type="button" className="btn-ghost text-xs flex items-center gap-1" onClick={() => set("instagram", [...e.instagram, ""])}>
        <Plus size={12} /> Add Instagram post
      </button>

      <div className="uppercase-label pt-2">Photos</div>
      {!e.id ? (
        <div className="text-xs" style={{ color: "var(--text-muted)" }}>Save this entry once, then you can add photos.</div>
      ) : (
        <>
          {e.photos.map((p, i) => (
            <div key={p.src} className="flex gap-3 items-start rounded p-3" style={{ border: "1px solid var(--border)" }}>
              <img src={`${SITE}/${p.src_sm}`} alt="" className="shrink-0 rounded" style={{ width: 64, height: 80, objectFit: "cover" }} />
              <div className="flex-1 min-w-0 space-y-2">
                <RowControls i={i} count={e.photos.length} testid="archive-photo" onMove={(a, d) => set("photos", move(e.photos, a, d))}
                  onRemove={(a) => set("photos", e.photos.filter((_, j) => j !== a))} />
                <Field label="Hidden description" hint={PHOTO_DESC_HINT}>
                  <input className={inputCls} value={p.alt || ""}
                    onChange={(x) => set("photos", e.photos.map((y, j) => (j === i ? { ...y, alt: x.target.value } : y)))} />
                </Field>
              </div>
            </div>
          ))}
          <label className="btn-ghost text-xs flex items-center gap-1 cursor-pointer w-fit" data-testid="archive-upload">
            <Upload size={12} /> {uploading ? `Uploading ${uploading}…` : "Add photos"}
            <input type="file" accept="image/*" multiple hidden disabled={!!uploading}
              onChange={(x) => { const f = [...x.target.files]; x.target.value = ""; f.length && upload(f); }} />
          </label>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>New photos are saved straight away; reordering and removals need Save.</div>
        </>
      )}

      <label className="flex items-center gap-2 text-sm pt-2 cursor-pointer" data-testid="archive-published">
        <input type="checkbox" checked={!!e.published} onChange={(x) => set("published", x.target.checked)} />
        Show on the website
      </label>
      <div className="flex gap-2 flex-wrap pt-1">
        <button type="button" className="btn-pill" onClick={save} disabled={saving || !e.title || !e.date} data-testid="archive-save">
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>Close</button>
        {e.id && <button type="button" className="btn-ghost ml-auto" style={{ color: "var(--error)" }} onClick={remove}>Delete entry</button>}
      </div>
    </div>
  );
}

function PastEventsTab() {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null); // entry object (new entries have no id)
  const load = () => api.get("/website/archive").then((r) => setData(r.data)).catch(() => setData(false));
  useEffect(() => { load(); }, []);

  if (data === null) return <div className="uppercase-label">Loading…</div>;
  if (data === false) return <div className="uppercase-label">Couldn't load past events.</div>;

  if (editing) {
    return (
      <div className="surface">
        <ArchiveEditor entry={editing} onChanged={load} onDone={() => { setEditing(null); load(); }} />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section>
        <div className="flex justify-between items-center mb-3 flex-wrap gap-2">
          <div className="uppercase-label">On the website ({data.entries.length})</div>
          <div className="flex gap-3 items-center">
            <a href={`${SITE}/past-events`} target="_blank" rel="noopener noreferrer" className="btn-ghost text-xs flex items-center gap-1">
              <ExternalLink size={12} /> View page
            </a>
            <button type="button" className="btn-ghost text-sm flex items-center gap-1" data-testid="archive-new"
              onClick={() => setEditing({ title: "", date: "", published: false, videos: [], instagram: [], photos: [] })}>
              <Plus size={14} /> New entry
            </button>
          </div>
        </div>
        <div className="surface">
          {data.entries.length === 0 && (
            <div className="p-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>
              No past events yet. Add one from "Recently finished" below, or start a new entry.
            </div>
          )}
          {data.entries.map((en, i) => (
            <button key={en.id} type="button" onClick={() => setEditing(en)} data-testid={`archive-entry-${i}`}
              className="w-full text-left px-6 py-3 flex justify-between items-center gap-4 text-sm"
              style={{ borderTop: i ? "1px solid var(--border)" : "none" }}>
              <div className="min-w-0">
                <div className="font-serif-display text-lg truncate">{en.title}</div>
                <div style={{ color: "var(--text-muted)" }}>
                  {fmtDay(en.date)}{en.city ? ` · ${en.city}` : ""} · {en.photos.length} photos · {en.videos.length} videos{(en.instagram || []).length ? ` · ${en.instagram.length} Instagram` : ""}
                </div>
              </div>
              <span className="uppercase-label shrink-0" style={{ color: en.published ? "var(--success)" : "var(--text-muted)" }}>
                {en.published ? "Live" : "Hidden"}
              </span>
            </button>
          ))}
        </div>
      </section>

      {data.suggestions.length > 0 && (
        <section>
          <div className="uppercase-label mb-3">Recently finished — not on the website yet</div>
          <div className="surface">
            {data.suggestions.map((sg, i) => (
              <div key={`${sg.source_type}-${sg.source_id}`} className="px-6 py-3 flex justify-between items-center gap-4 text-sm"
                style={{ borderTop: i ? "1px solid var(--border)" : "none" }}>
                <div className="min-w-0">
                  <div className="truncate">{sg.venue || sg.title}</div>
                  <div style={{ color: "var(--text-muted)" }}>
                    {fmtDay(sg.date)}{sg.city ? ` · ${sg.city}` : ""} · {sg.source_type === "event" ? "Workshop" : sg.title}
                  </div>
                </div>
                <button type="button" className="btn-ghost text-xs flex items-center gap-1 shrink-0" data-testid={`archive-suggest-${i}`}
                  onClick={() => setEditing({
                    title: sg.venue ? `${sg.title} — ${sg.venue}` : sg.title, date: sg.date, end_date: sg.end_date,
                    city: sg.city, venue: sg.venue, published: false, videos: [], instagram: sg.instagram ? [sg.instagram] : [], photos: [],
                    source_type: sg.source_type, source_id: sg.source_id,
                  })}>
                  <Plus size={12} /> Add to past events
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// Press coverage: articles (a link and/or scanned clippings) tagged to past
// events and productions. Shown on /press, featured quotes on the homepage,
// "In the press" under tagged past events, "Press (n)" under tagged Works.
const fmtPressDate = (d) => (/^\d{4}$/.test(d || "") ? d : fmtDay(d));

function TagPicker({ label, hint, options, selected, onChange, testid }) {
  const byId = Object.fromEntries(options.map((o) => [o.id, o]));
  const left = options.filter((o) => !selected.includes(o.id));
  return (
    <Field label={label} hint={hint}>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-2 pb-1">
          {selected.map((id) => (
            <span key={id} className="text-xs rounded px-2 py-1 flex items-center gap-1" style={{ border: "1px solid var(--border)" }}>
              {byId[id]?.label || "Removed"}
              <button type="button" onClick={(x) => { x.preventDefault(); onChange(selected.filter((y) => y !== id)); }} title="Remove" className="p-0.5">
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      {left.length > 0 && (
        <select className={inputCls} value="" data-testid={testid} onChange={(x) => x.target.value && onChange([...selected, x.target.value])}>
          <option value="">Add…</option>
          {left.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      )}
    </Field>
  );
}

function PressEditor({ item, events, productions, onDone, onChanged }) {
  const [e, setE] = useState(() => ({ ...item, clippings: item.clippings || [], archive_ids: item.archive_ids || [], production_ids: item.production_ids || [] }));
  const [yearOnly, setYearOnly] = useState(/^\d{4}$/.test(item.date || ""));
  const [saving, setSaving] = useState(false);
  const [looking, setLooking] = useState(false);
  const [uploading, setUploading] = useState(0);
  const set = (k, v) => setE((x) => ({ ...x, [k]: v }));

  const lookup = async () => {
    setLooking(true);
    try {
      const { data } = await api.post("/website/press/lookup", { url: e.url });
      const filled = Object.entries(data).filter(([k, v]) => v && !e[k]);
      if (!filled.length) { toast("Nothing new found on that page — the details are as you've filled them"); return; }
      setE((x) => ({ ...x, ...Object.fromEntries(filled) }));
      if (data.date && !e.date) setYearOnly(false);
      toast.success("Filled in from the article — please check it");
    } catch (err) {
      toast.error(formatApiErrorDetail(err?.response?.data?.detail) || "Couldn't read that page — fill the details in by hand");
    } finally {
      setLooking(false);
    }
  };

  const payload = () => ({
    headline: e.headline, publication: e.publication, author: e.author, date: e.date, url: e.url,
    url_dead: !!e.url_dead, archive_url: e.archive_url, quote: e.quote, featured: !!e.featured,
    published: !!e.published, show_clippings: !!e.show_clippings, archive_ids: e.archive_ids,
    production_ids: e.production_ids, clippings: e.clippings.map((c) => ({ src: c.src })),
  });

  const save = async () => {
    setSaving(true);
    try {
      const r = e.id ? await api.put(`/website/press/${e.id}`, payload()) : await api.post("/website/press", payload());
      toast.success(e.published ? "Saved — live on the website" : "Saved (not shown on the website yet)");
      onChanged();
      if (e.id) onDone(); else setE((x) => ({ ...x, id: r.data.id }));
    } catch (err) {
      toast.error(formatApiErrorDetail(err?.response?.data?.detail) || "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  const upload = async (files) => {
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append("file", file);
        const r = await api.post(`/website/press/${e.id}/clippings`, form, { headers: { "Content-Type": "multipart/form-data" } });
        setE((x) => ({ ...x, clippings: r.data.clippings }));
        onChanged();
      } catch (err) {
        toast.error(formatApiErrorDetail(err?.response?.data?.detail) || `Couldn't upload ${file.name}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete this ${e.publication || ""} article and its scans?`)) return;
    try {
      await api.delete(`/website/press/${e.id}`);
      toast.success("Deleted");
      onChanged();
      onDone();
    } catch (err) {
      toast.error(formatApiErrorDetail(err?.response?.data?.detail) || "Couldn't delete");
    }
  };

  return (
    <div className="px-6 py-5 space-y-3" data-testid="press-editor">
      <Field label="Article link" hint="Optional for print-only articles. Paste the link, then tap Fill in to copy the headline, paper, writer and date from the page.">
        <div className="flex gap-2">
          <input className={inputCls} value={e.url || ""} placeholder="https://www.thehindu.com/…" onChange={(x) => set("url", x.target.value)} data-testid="press-url" />
          <button type="button" className="btn-ghost text-xs flex items-center gap-1 shrink-0" onClick={lookup} disabled={looking || !(e.url || "").trim()} data-testid="press-lookup">
            <Wand2 size={12} /> {looking ? "Reading…" : "Fill in"}
          </button>
        </div>
      </Field>
      <Field label="Headline" hint="Optional — leave empty for a quote without an article.">
        <input className={inputCls} value={e.headline || ""} onChange={(x) => set("headline", x.target.value)} data-testid="press-headline" />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Newspaper / magazine"><input className={inputCls} value={e.publication || ""} placeholder="e.g. The Hindu" onChange={(x) => set("publication", x.target.value)} data-testid="press-publication" /></Field>
        <Field label="Written by" hint="Optional"><input className={inputCls} value={e.author || ""} placeholder="e.g. Rupa Srikanth" onChange={(x) => set("author", x.target.value)} /></Field>
      </div>
      <div className="flex gap-3 flex-wrap items-end">
        {yearOnly ? (
          <Field label="Year"><input className={inputCls} inputMode="numeric" maxLength={4} style={{ width: 110 }} value={e.date || ""} placeholder="2009"
            onChange={(x) => set("date", x.target.value.replace(/\D/g, ""))} data-testid="press-year" /></Field>
        ) : (
          <Field label="Date"><input type="date" className={inputCls} value={e.date || ""} onChange={(x) => set("date", x.target.value)} data-testid="press-date" /></Field>
        )}
        <label className="flex items-center gap-2 text-sm cursor-pointer pb-2">
          <input type="checkbox" checked={yearOnly} onChange={(x) => { setYearOnly(x.target.checked); set("date", x.target.checked ? (e.date || "").slice(0, 4) : ""); }} />
          I only know the year
        </label>
      </div>
      <Field label="Quote" hint="A line or two from the article, without quote marks. Shown on the press page — and on the homepage if you feature it.">
        <textarea className={inputCls} rows={3} value={e.quote || ""} onChange={(x) => set("quote", x.target.value)} data-testid="press-quote" />
      </Field>
      <label className="flex items-center gap-2 text-sm cursor-pointer" data-testid="press-featured">
        <input type="checkbox" checked={!!e.featured} onChange={(x) => set("featured", x.target.checked)} />
        Feature this quote on the homepage
      </label>

      <TagPicker label="About which past events" hint="Optional. The article is listed under these on the Past events page."
        options={events.map((v) => ({ id: v.id, label: `${v.title} · ${fmtDay(v.date)}${v.published ? "" : " (hidden)"}` }))}
        selected={e.archive_ids} onChange={(v) => set("archive_ids", v)} testid="press-events" />
      <TagPicker label="About which productions" hint="Optional. Adds a “Press” link under the production on the homepage."
        options={productions.map((p) => ({ id: p.id, label: `${p.title}${p.show_on_website ? "" : " (hidden)"}` }))}
        selected={e.production_ids} onChange={(v) => set("production_ids", v)} testid="press-productions" />

      <div className="uppercase-label pt-2">Scans of the clipping</div>
      {!e.id ? (
        <div className="text-xs" style={{ color: "var(--text-muted)" }}>Save this article once, then you can add scans (photos or PDF).</div>
      ) : (
        <>
          {e.clippings.map((c, i) => (
            <div key={c.src} className="flex gap-3 items-center rounded p-3" style={{ border: "1px solid var(--border)" }}>
              <a href={`${SITE}/${c.src}`} target="_blank" rel="noopener noreferrer" className="shrink-0">
                {c.kind === "pdf"
                  ? <div className="rounded flex items-center justify-center" style={{ width: 64, height: 80, border: "1px solid var(--border)" }}><FileText size={22} /></div>
                  : <img src={`${SITE}/${c.src_sm}`} alt="" className="rounded" style={{ width: 64, height: 80, objectFit: "cover", objectPosition: "top" }} />}
              </a>
              <RowControls i={i} count={e.clippings.length} testid="press-clip" onMove={(a, d) => set("clippings", move(e.clippings, a, d))}
                onRemove={(a) => set("clippings", e.clippings.filter((_, j) => j !== a))} />
            </div>
          ))}
          <label className="btn-ghost text-xs flex items-center gap-1 cursor-pointer w-fit" data-testid="press-upload">
            <Upload size={12} /> {uploading ? `Uploading ${uploading}…` : "Add scans"}
            <input type="file" accept="image/*,application/pdf" multiple hidden disabled={!!uploading}
              onChange={(x) => { const f = [...x.target.files]; x.target.value = ""; f.length && upload(f); }} />
          </label>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>New scans are saved straight away; reordering and removals need Save.</div>
          <label className="flex items-center gap-2 text-sm cursor-pointer" data-testid="press-show-clippings">
            <input type="checkbox" checked={!!e.show_clippings} onChange={(x) => set("show_clippings", x.target.checked)} />
            Show the scans on the website
          </label>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>Off: they stay here as your private archive. The article itself belongs to the newspaper, so only turn this on if you're comfortable sharing the full page.</div>
        </>
      )}

      {(e.url || "").trim() && (
        <>
          <Field label="Archived copy" hint="Filled in automatically a minute or so after you save (a copy kept by the Internet Archive, in case the newspaper removes the article). You can also paste one yourself.">
            <input className={inputCls} value={e.archive_url || ""} placeholder="https://web.archive.org/web/…" onChange={(x) => set("archive_url", x.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={!!e.url_dead} onChange={(x) => set("url_dead", x.target.checked)} />
            The original link no longer works — link to the archived copy instead
          </label>
        </>
      )}

      <label className="flex items-center gap-2 text-sm pt-2 cursor-pointer" data-testid="press-published">
        <input type="checkbox" checked={!!e.published} onChange={(x) => set("published", x.target.checked)} />
        Show on the website
      </label>
      <div className="flex gap-2 flex-wrap pt-1">
        <button type="button" className="btn-pill" onClick={save} disabled={saving || !(e.publication || "").trim() || !e.date} data-testid="press-save">
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>Close</button>
        {e.id && <button type="button" className="btn-ghost ml-auto" style={{ color: "var(--error)" }} onClick={remove}>Delete article</button>}
      </div>
    </div>
  );
}

function PressTab() {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null); // item object (new items have no id)
  const load = () => api.get("/website/press").then((r) => setData(r.data)).catch(() => setData(false));
  useEffect(() => { load(); }, []);

  if (data === null) return <div className="uppercase-label">Loading…</div>;
  if (data === false) return <div className="uppercase-label">Couldn't load press coverage.</div>;

  if (editing) {
    return (
      <div className="surface">
        <PressEditor item={editing} events={data.events} productions={data.productions} onChanged={load}
          onDone={() => { setEditing(null); load(); }} />
      </div>
    );
  }

  return (
    <section>
      <div className="flex justify-between items-center mb-3 flex-wrap gap-2">
        <div className="uppercase-label">Articles ({data.items.length})</div>
        <div className="flex gap-3 items-center">
          <a href={`${SITE}/press`} target="_blank" rel="noopener noreferrer" className="btn-ghost text-xs flex items-center gap-1">
            <ExternalLink size={12} /> View page
          </a>
          <button type="button" className="btn-ghost text-sm flex items-center gap-1" data-testid="press-new"
            onClick={() => setEditing({ publication: "", date: "", published: true, featured: false, show_clippings: false, archive_ids: [], production_ids: [], clippings: [] })}>
            <Plus size={14} /> New article
          </button>
        </div>
      </div>
      <div className="surface">
        {data.items.length === 0 && (
          <div className="p-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>No articles yet.</div>
        )}
        {data.items.map((it, i) => (
          <button key={it.id} type="button" onClick={() => setEditing(it)} data-testid={`press-item-${i}`}
            className="w-full text-left px-6 py-3 flex justify-between items-center gap-4 text-sm"
            style={{ borderTop: i ? "1px solid var(--border)" : "none" }}>
            <div className="min-w-0">
              <div className="font-serif-display text-lg truncate">{it.headline || (it.quote ? `“${it.quote}”` : it.publication)}</div>
              <div style={{ color: "var(--text-muted)" }}>
                {it.publication} · {fmtPressDate(it.date)}
                {it.url ? " · link" : ""}{it.clippings.length ? ` · ${it.clippings.length} scan${it.clippings.length > 1 ? "s" : ""}` : ""}
                {it.archive_ids.length + it.production_ids.length ? ` · ${it.archive_ids.length + it.production_ids.length} tagged` : ""}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {it.featured && <Star size={14} style={{ color: "var(--primary)" }} aria-label="On the homepage" />}
              <span className="uppercase-label" style={{ color: it.published ? "var(--success)" : "var(--text-muted)" }}>
                {it.published ? "Live" : "Hidden"}
              </span>
            </div>
          </button>
        ))}
      </div>
      <p className="text-xs mt-3" style={{ color: "var(--text-muted)" }}>Starred articles have their quote on the homepage. Newest first.</p>
    </section>
  );
}

const TABS = [
  { key: "productions", label: "Productions" },
  { key: "videos", label: "Videos" },
  { key: "gallery", label: "Gallery" },
  { key: "past", label: "Past events" },
  { key: "press", label: "Press" },
];

export default function WebsitePage() {
  const [content, setContent] = useState(null);
  const [tab, setTab] = useState("productions");

  useEffect(() => {
    api.get("/website/content").then((r) => setContent(r.data)).catch(() => setContent(false));
  }, []);

  return (
    <div data-testid="website-page" className="space-y-6">
      <header className="flex items-end justify-between flex-wrap gap-4">
        <div>
          <div className="uppercase-label mb-2">www.pravaahacfm.com</div>
          <h1 className="font-serif-display text-4xl sm:text-5xl">Website</h1>
        </div>
        <a href={SITE} target="_blank" rel="noopener noreferrer" className="btn-ghost text-xs flex items-center gap-1">
          <ExternalLink size={13} /> View website
        </a>
      </header>

      <div className="flex gap-2 flex-wrap">
        {TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)} data-testid={`website-tab-${t.key}`}
            className="px-4 py-2 rounded text-sm border"
            style={{ borderColor: tab === t.key ? "var(--primary)" : "var(--border)", color: tab === t.key ? "var(--primary)" : "var(--text)" }}>
            {t.label}
          </button>
        ))}
      </div>

      {content === null && <div className="uppercase-label">Loading…</div>}
      {content === false && <div className="uppercase-label">Couldn't load the website content.</div>}
      {content && tab === "productions" && <ProductionsTab initial={content.productions} onSaved={setContent} />}
      {content && tab === "videos" && <VideosTab initial={content.videos} onSaved={setContent} />}
      {content && tab === "gallery" && <GalleryTab initial={content.gallery} onSaved={setContent} />}
      {tab === "past" && <PastEventsTab />}
      {tab === "press" && <PressTab />}
    </div>
  );
}
