# Adavu Studio

Two-part version of Adavu Pose Capture. The root `index.html` is still the live
single-page app; nothing here changes it. Read `../capture3-NOTES.md` first for
the editor's invariants.

**Flow:** expert captures, labels and sends → helpers clean → expert reviews,
refines, sends back, approves, exports.

| Page | Who | File |
|---|---|---|
| `/capture` | expert | `static/capture.html` |
| `/clean` | helpers (and expert) | `static/clean.html` |
| `/review` | expert | `static/review.html` |
| `/users` | expert | `static/users.html` |

`static/editor.js` is the shared cutout editor (lifted from `index.html`, plus
touch). `static/pose.js` opens a server pose in it, with autosave.

## Run it locally

    pip install -r requirements.txt
    set ADAVU_DATA=%LOCALAPPDATA%\adavu-studio
    python server.py create-expert you@example.com "Your name"
    python -m uvicorn server:app --port 8002

Then open http://127.0.0.1:8002. Keep `ADAVU_DATA` outside Dropbox: syncing a
live SQLite database can corrupt it. Tests: `pip install pytest httpx`, then
`python -m pytest tests`.

## Things to know

- Only alpha is edited, so the server keeps one JPEG per pose plus grey masks
  (R=G=B=alpha, fully opaque). Never upload an RGBA cutout as the mask.
- Statuses: waiting → cleaning → review → approved.
- Every save carries `rev`; a stale one gets 409. Sending is idempotent by
  `client_key`, so a retried upload can't duplicate a pose.
- A claim untouched for 24 h returns to the queue. A sent-back pose is held
  3 days for whoever cleaned it.
- Every POST/PUT/PATCH/DELETE needs the header `X-Adavu: 1` (CSRF guard).
- In production set `ADAVU_SECURE=1`, and `ADAVU_PROXY=1` behind nginx, which
  must overwrite `X-Real-IP` with the real visitor address. Behind Cloudflare
  that needs real_ip config, or everyone shares one login limit.
- Netlify publishes the whole `Adavu` branch, so pushing this folder makes its
  source public at adavu.netlify.app. It holds no secrets; keep it that way.

## Live server

- https://adavu.pravaahacfm.com: VPS 72.61.171.122, service `adavu` (uvicorn on
  127.0.0.1:8002), code in `/opt/adavu/studio`, data in `/var/lib/adavu`,
  nginx site `adavu.pravaahacfm.com`.
- Email uses the Pravaaha app's Resend key, copied to `/etc/adavu.env` (root
  only). If that key changes, update this file and restart `adavu`.
- To update: copy the changed files to `/opt/adavu/studio`, then
  `systemctl restart adavu`.

## To do

- **Server-side AI cutout.** Compare the browser cleaner with RMBG 1.4, BiRefNet
  and RMBG 2.0 on her real footage (quality and time per still), on a PC first.
  BRIA's models are non-commercial (fine for this personal project) and gated on
  Hugging Face. The VPS has 1 CPU and about 2.8 GB free: 1.4 fits, 2.0 is risky.
  Needs: a clip or stills, and a Hugging Face token.
