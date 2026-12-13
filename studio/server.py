"""Adavu Studio: capture -> crowd cleaning -> expert review.

Only alpha is ever hand-edited (colour always comes from the original JPEG), so
the server stores one JPEG per pose plus small greyscale masks, never RGBA
cutouts. Every submitted mask is kept as a version, so a bad edit is reversible.

Config (environment): ADAVU_DATA (data folder), ADAVU_SECURE=1 (HTTPS-only
cookie), ADAVU_PROXY=1 (trust X-Real-IP from nginx), ADAVU_SITE (public address,
for links in emails). Email goes through Resend: RESEND_API_KEY, RESEND_FROM.
First expert account:  python server.py create-expert <email> <name>
"""
import base64, hashlib, hmac, html, io, json, logging, os, re, secrets, sqlite3, sys, time, urllib.error, urllib.request
from contextlib import contextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

HERE = Path(__file__).parent
DATA = Path(os.environ.get("ADAVU_DATA", HERE / "data"))
SECURE = os.environ.get("ADAVU_SECURE") == "1"
PROXY = os.environ.get("ADAVU_PROXY") == "1"
COOKIE = "adavu_session"
SESSION_S = 30 * 86400
CLAIM_S = 24 * 3600          # an untouched claim returns to the pool
PREFER_S = 3 * 86400         # a sent-back pose waits this long for its cleaner
LOCK_S = 15 * 60
MAX_CLAIMS = 5
MAX_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 20_000_000
MAIL_KEY = os.environ.get("RESEND_API_KEY", "")
MAIL_FROM = os.environ.get("RESEND_FROM", "")
MAIL_URL = os.environ.get("ADAVU_MAIL_URL", "https://api.resend.com/emails")
SITE = os.environ.get("ADAVU_SITE", "").rstrip("/")
log = logging.getLogger("adavu")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN('expert','cleaner')), pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS failures(key TEXT PRIMARY KEY, n INTEGER NOT NULL, until REAL NOT NULL);
CREATE TABLE IF NOT EXISTS poses(
  id INTEGER PRIMARY KEY, client_key TEXT UNIQUE NOT NULL,
  bani TEXT NOT NULL, movement TEXT NOT NULL, tag TEXT NOT NULL,
  video_name TEXT NOT NULL, video_time REAL NOT NULL,
  width INTEGER NOT NULL, height INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN('waiting','cleaning','review','approved','deleted')),
  assigned_to INTEGER REFERENCES users(id), preferred_to INTEGER REFERENCES users(id),
  cleaned_by INTEGER REFERENCES users(id), touched REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '', rev INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS versions(
  id INTEGER PRIMARY KEY, pose_id INTEGER NOT NULL REFERENCES poses(id),
  kind TEXT NOT NULL CHECK(kind IN('ai','clean','expert')), user_id INTEGER REFERENCES users(id),
  file TEXT NOT NULL, sealed INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS versions_pose ON versions(pose_id);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, pose_id INTEGER NOT NULL REFERENCES poses(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN('done','sendback')), points INTEGER NOT NULL, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS events_user ON events(user_id, created);
"""


def connect():
    con = sqlite3.connect(DATA / "adavu.db", timeout=15, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    return con


@contextmanager
def tx():
    """One write transaction. IMMEDIATE, so two cleaners can't claim one pose."""
    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        yield con
        con.execute("COMMIT")
    except BaseException:
        if con.in_transaction:
            con.execute("ROLLBACK")
        raise
    finally:
        con.close()


def rows(sql, args=()):
    con = connect()
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def init():
    (DATA / "images").mkdir(parents=True, exist_ok=True)
    con = connect()
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript(SCHEMA)
    if con.execute("PRAGMA user_version").fetchone()[0] < 1:
        # Leaderboard points started after some images were already cleaned: credit those once.
        con.execute("INSERT INTO events(pose_id,user_id,kind,points,created) SELECT id,cleaned_by,'done',1,touched "
                    "FROM poses WHERE cleaned_by IS NOT NULL AND status IN('review','approved')")
        con.execute("PRAGMA user_version=1")
    con.close()


# ---------- PINs and sessions ----------
def hash_pin(pin, salt=None):
    salt = salt or secrets.token_bytes(16)
    h = hashlib.scrypt(pin.encode(), salt=salt, n=2**14, r=8, p=1)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()


def pin_ok(pin, stored):
    return hmac.compare_digest(hash_pin(pin, base64.b64decode(stored.split("$")[0])), stored)


def new_pin():
    return f"{secrets.randbelow(10**6):06d}"


DUMMY = hash_pin("not-a-pin")  # unknown emails cost the same time as known ones


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def norm_email(s):
    s = s.strip().lower()
    if s.count("@") != 1 or " " in s or s[0] == "@" or s[-1] == "@":
        raise HTTPException(400, "That doesn't look like an email address.")
    return s


def session_user(request):
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    r = rows("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id "
             "WHERE s.token=? AND s.expires>? AND u.active=1", (digest(token), time.time()))
    return r[0] if r else None


def user(request: Request):
    u = session_user(request)
    if not u:
        raise HTTPException(401, "Please sign in.")
    return u


def expert(u=Depends(user)):
    if u["role"] != "expert":
        raise HTTPException(403, "Only the expert can do that.")
    return u


# ---------- images ----------
def read_image(f, fmt, size=None):
    raw = f.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "That image is too large.")
    try:
        img = Image.open(io.BytesIO(raw), formats=[fmt])  # header only, so far
        big = img.width * img.height > MAX_PIXELS
        if not big:
            img.load()
    except Exception:
        raise HTTPException(400, "That image could not be read.")
    if big:
        raise HTTPException(413, "That image is too large.")
    if size and img.size != size:
        raise HTTPException(400, "The image size does not match the capture.")
    return raw, img


def mask_of(img):
    # The browser sends an opaque grey PNG (R=G=B=alpha). Take one channel rather
    # than convert('L'), whose luma weighting may round.
    return img if img.mode == "L" else img.convert("RGB").getchannel(0)


def pose_dir(pid):
    return DATA / "images" / str(pid)


def write_mask(pid, mask):
    """Store a mask and refresh the thumbnail; returns the mask's file name."""
    d = pose_dir(pid)
    name = secrets.token_hex(8) + ".png"
    mask.save(d / name)
    with Image.open(d / "original.jpg") as o:
        thumb = o.convert("RGB")
    thumb.thumbnail((360, 360))
    thumb.putalpha(mask.resize(thumb.size))
    tmp = d / (secrets.token_hex(4) + ".tmp")
    thumb.save(tmp, "PNG")
    os.replace(tmp, d / "thumb.png")
    return name


# ---------- poses ----------
POSE_SQL = ("SELECT p.*, a.name assigned_name, c.name cleaned_name FROM poses p "
            "LEFT JOIN users a ON a.id=p.assigned_to LEFT JOIN users c ON c.id=p.cleaned_by ")
# Args: the asking user's id, and the time before which a hold has lapsed.
AVAILABLE = "(preferred_to IS NULL OR preferred_to=? OR touched<?)"


def pose_json(p):
    keys = ("id", "bani", "movement", "tag", "width", "height", "video_time", "status",
            "note", "rev", "assigned_to", "assigned_name", "cleaned_name", "created", "touched")
    return {k: p[k] for k in keys}


def get_pose(con, pid, u, rev=None):
    p = con.execute(POSE_SQL + "WHERE p.id=? AND p.status<>'deleted'", (pid,)).fetchone()
    mine = p and p["status"] == "cleaning" and p["assigned_to"] == u["id"]
    if not p or (u["role"] != "expert" and not mine):
        raise HTTPException(404, "That image isn't assigned to you any more.")
    if rev is not None and p["rev"] != rev:
        raise HTTPException(409, "This image changed somewhere else. Reopen it to get the latest.")
    return p


def set_pose(con, pid, **kw):
    kw["touched"] = time.time()
    cols = ", ".join(f"{k}=?" for k in kw)  # keys are literals in this file
    con.execute(f"UPDATE poses SET {cols}, rev=rev+1 WHERE id=?", (*kw.values(), pid))


def seal(con, pid):
    con.execute("UPDATE versions SET sealed=1 WHERE pose_id=?", (pid,))


def release_stale(con):
    cutoff = (time.time() - CLAIM_S,)
    con.execute("UPDATE versions SET sealed=1 WHERE pose_id IN "
                "(SELECT id FROM poses WHERE status='cleaning' AND touched<?)", cutoff)
    con.execute("UPDATE poses SET status='waiting', assigned_to=NULL, rev=rev+1 "
                "WHERE status='cleaning' AND touched<?", cutoff)


def out(con, pid):
    return pose_json(con.execute(POSE_SQL + "WHERE p.id=?", (pid,)).fetchone())


def latest(con, pid):
    return con.execute("SELECT * FROM versions WHERE pose_id=? ORDER BY id DESC LIMIT 1", (pid,)).fetchone()


# ---------- app ----------
init()
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(request, call_next):
    # A custom header can't be sent cross-site without CORS, which is never granted.
    if request.method not in ("GET", "HEAD") and request.headers.get("x-adavu") != "1":
        return Response("Bad request", 400)
    r = await call_next(request)
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["X-Frame-Options"] = "DENY"
    r.headers["Referrer-Policy"] = "no-referrer"
    r.headers.setdefault("Cache-Control", "no-store" if request.url.path.startswith("/api/") else "no-cache")
    return r


class Login(BaseModel):
    email: str = Field(max_length=200)
    pin: str = Field(max_length=50)


def checked_pin(request, email, pin):
    """The user for this email and PIN, counted against the wrong-guess limits."""
    email, now = email.strip().lower(), time.time()
    ip = (PROXY and request.headers.get("x-real-ip")) or request.client.host
    limits = {"e:" + email: 5, "ip:" + ip: 30}
    with tx() as con:
        con.execute("DELETE FROM failures WHERE until<?", (now,))
        for k, limit in limits.items():
            f = con.execute("SELECT n FROM failures WHERE key=?", (k,)).fetchone()
            if f and f["n"] >= limit:
                raise HTTPException(429, "Too many wrong tries. Wait 15 minutes and try again.")
        # Counted before checking, so parallel guesses can't slip past the limit.
        for k in limits:
            con.execute("INSERT INTO failures VALUES(?,1,?) ON CONFLICT(key) DO UPDATE "
                        "SET n=n+1, until=excluded.until", (k, now + LOCK_S))
        u = con.execute("SELECT * FROM users WHERE email=? AND active=1", (email,)).fetchone()
    if not pin_ok(pin.strip(), u["pin_hash"] if u else DUMMY) or not u:
        raise HTTPException(401, "That email and PIN don't match.")
    with tx() as con:
        con.execute("DELETE FROM failures WHERE key=?", ("e:" + email,))
        con.execute("UPDATE failures SET n=n-1 WHERE key=?", ("ip:" + ip,))
    return u


@app.post("/api/login")
def login(b: Login, request: Request, response: Response):
    u, now = checked_pin(request, b.email, b.pin), time.time()
    token = secrets.token_urlsafe(32)
    with tx() as con:
        con.execute("DELETE FROM sessions WHERE expires<?", (now,))
        con.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token), u["id"], now + SESSION_S))
    response.set_cookie(COOKIE, token, max_age=SESSION_S, httponly=True, secure=SECURE, samesite="lax")
    return {"name": u["name"], "role": u["role"]}


@app.post("/api/logout")
def logout(request: Request, response: Response):
    with tx() as con:
        con.execute("DELETE FROM sessions WHERE token=?", (digest(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE)
    return {}


@app.get("/api/me")
def me(u=Depends(user)):
    return {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"],
            "mail": bool(MAIL_KEY and MAIL_FROM)}


class NewPin(BaseModel):
    old: str = Field(max_length=50)
    new: str = Field(max_length=50)


@app.post("/api/me/pin")
def change_pin(b: NewPin, request: Request, u=Depends(user)):
    new = b.new.strip()
    if not re.fullmatch(r"\d{4,12}", new):
        raise HTTPException(400, "Use 4 to 12 digits for the new PIN.")
    if len(set(new)) == 1 or new in "01234567890" or new in "09876543210":
        raise HTTPException(400, "That PIN is too easy to guess. Try another.")
    try:
        checked_pin(request, u["email"], b.old)
    except HTTPException as e:
        if e.status_code == 401:
            raise HTTPException(400, "Your current PIN isn't right.")
        raise
    with tx() as con:
        con.execute("UPDATE users SET pin_hash=? WHERE id=?", (hash_pin(new), u["id"]))
        # Sign out everywhere else, in case the old PIN was known to someone.
        con.execute("DELETE FROM sessions WHERE user_id=? AND token<>?",
                    (u["id"], digest(request.cookies.get(COOKIE, ""))))
    return {}


# ---------- email ----------
def send_mail(to, subject, body_html, sender):
    """Send one email; returns None, or a short reason it failed."""
    if not (MAIL_KEY and MAIL_FROM):
        return "Email isn't set up on this server."
    name = re.sub(r"[^\w .'-]", "", sender["name"]).strip() or "Adavu Studio"
    msg = {"from": f"{name} via Adavu Studio <{MAIL_FROM}>", "to": [to], "reply_to": sender["email"],
           "subject": subject, "html": body_html}
    req = urllib.request.Request(MAIL_URL, json.dumps(msg).encode(), headers={
        "Authorization": f"Bearer {MAIL_KEY}", "Content-Type": "application/json", "User-Agent": "adavu-studio"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read()
        return None
    except urllib.error.HTTPError as e:
        log.error("email to %s refused: %s %s", to, e.code, e.read()[:300])
        return "The email service refused it."
    except OSError as e:
        log.error("email to %s failed: %s", to, e)
        return "The email service could not be reached."


def site(request):
    return SITE or str(request.base_url).rstrip("/")


def mail_page(heading, inner, link):
    return f"""<div style="background:#f5efe8;padding:24px 0;font-family:Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #eadfd1;border-radius:8px;padding:28px 32px">
<div style="font-size:12px;letter-spacing:2px;color:#a89886;text-transform:uppercase;margin-bottom:6px">Adavu Studio</div>
<div style="font-size:21px;color:#8a5a12;font-weight:700;margin-bottom:18px">{heading}</div>
<div style="font-size:15px;color:#2c2926;line-height:1.55">{inner}</div>
<div style="margin:24px 0 4px"><a href="{link}" style="display:inline-block;background:#c9952c;color:#1a1816;text-decoration:none;padding:11px 24px;border-radius:999px;font-weight:600;font-size:14px">Open Adavu Studio</a></div>
</div></div>"""


def pin_mail(request, sender, t, pin, first):
    e = html.escape
    link = site(request) + "/login"
    if first:
        heading, lead = "You're invited", f"{e(sender['name'])} has invited you to help clean up dance pose images."
    else:
        heading, lead = "Your new PIN", "Here is your new PIN. The old one no longer works."
    inner = (f"Hi {e(t['name'])},<br><br>{lead}<br><br>Sign in at <a href=\"{link}\">{e(link)}</a> with<br>"
             f"Email: <b>{e(t['email'])}</b><br>PIN: <b style=\"font-size:18px;letter-spacing:2px\">{pin}</b><br><br>"
             "You can change your PIN after signing in.")
    subject = f"Your invitation to Adavu Studio" if first else "Your new Adavu Studio PIN"
    return send_mail(t["email"], subject, mail_page(heading, inner, link), sender)


# ----- users (expert) -----
class NewUser(BaseModel):
    email: str = Field(max_length=200)
    name: str = Field(max_length=80)
    send: bool = False


class SendOpt(BaseModel):
    send: bool = False


@app.get("/api/users")
def list_users(u=Depends(expert)):
    return [dict(r) for r in rows(
        "SELECT id,email,name,role,active,"
        "(SELECT count(*) FROM poses p WHERE p.cleaned_by=users.id AND p.status<>'deleted') cleaned, "
        "(SELECT coalesce(sum(points),0) FROM events e WHERE e.user_id=users.id) points, "
        "(SELECT count(*) FROM events e WHERE e.user_id=users.id AND e.kind='sendback') sent_back "
        "FROM users ORDER BY role DESC, name")]


@app.post("/api/users")
def add_user(b: NewUser, request: Request, u=Depends(expert)):
    email, pin, name = norm_email(b.email), new_pin(), b.name.strip()
    if not name:
        raise HTTPException(400, "Enter a name.")
    with tx() as con:
        old = con.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
        if old and old["active"]:
            raise HTTPException(409, "Someone with that email already exists.")
        if old:  # re-adding someone who was removed keeps their history
            con.execute("UPDATE users SET active=1,name=?,pin_hash=? WHERE id=?", (name, hash_pin(pin), old["id"]))
        else:
            con.execute("INSERT INTO users(email,name,role,pin_hash,created) VALUES(?,?,'cleaner',?,?)",
                        (email, name, hash_pin(pin), time.time()))
    r = {"email": email, "name": name, "pin": pin}
    if b.send:  # the account stands even if the email fails; the PIN is shown either way
        r["email_error"] = pin_mail(request, u, r, pin, True)
    return r


@app.post("/api/users/{uid}/pin")
def reset_pin(uid: int, request: Request, b: SendOpt | None = None, u=Depends(expert)):
    pin = new_pin()
    with tx() as con:
        t = con.execute("SELECT * FROM users WHERE id=? AND active=1", (uid,)).fetchone()
        if not t:
            raise HTTPException(404, "No such user.")
        con.execute("UPDATE users SET pin_hash=? WHERE id=?", (hash_pin(pin), uid))
        con.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
        con.execute("DELETE FROM failures WHERE key=?", ("e:" + t["email"],))
    r = {"email": t["email"], "name": t["name"], "pin": pin}
    if b and b.send:
        r["email_error"] = pin_mail(request, u, t, pin, False)
    return r


class Message(BaseModel):
    to: list[int] = Field(min_length=1, max_length=100)
    subject: str = Field(min_length=1, max_length=150)
    message: str = Field(min_length=1, max_length=5000)


@app.post("/api/mail")
def mail_helpers(b: Message, request: Request, u=Depends(expert)):
    marks = ",".join("?" * len(b.to))
    ts = rows(f"SELECT * FROM users WHERE active=1 AND role='cleaner' AND id IN ({marks})", b.to)
    if not ts:
        raise HTTPException(400, "Choose who to send it to.")
    link = site(request)
    sent, failed = 0, []
    for i, t in enumerate(ts):  # one email each, so helpers don't see each other's addresses
        if i:
            time.sleep(0.6)  # Resend allows about two a second
        inner = f"Hi {html.escape(t['name'])},<br><br>" + html.escape(b.message.strip()).replace("\n", "<br>")
        err = send_mail(t["email"], b.subject.strip(), mail_page(html.escape(b.subject.strip()), inner, link), u)
        if err:
            failed.append(t["name"])
        else:
            sent += 1
    return {"sent": sent, "failed": failed}


@app.delete("/api/users/{uid}")
def remove_user(uid: int, u=Depends(expert)):
    with tx() as con:
        t = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        if not t or t["role"] == "expert":
            raise HTTPException(400, "That account can't be removed.")
        con.execute("UPDATE users SET active=0 WHERE id=?", (uid,))
        con.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
        con.execute("UPDATE versions SET sealed=1 WHERE user_id=?", (uid,))
        con.execute("UPDATE poses SET status='waiting',assigned_to=NULL,rev=rev+1 "
                    "WHERE status='cleaning' AND assigned_to=?", (uid,))
        con.execute("UPDATE poses SET preferred_to=NULL WHERE preferred_to=?", (uid,))
    return {}


# ----- capture (expert) -----
@app.post("/api/poses")
def send_pose(client_key: str = Form(min_length=8, max_length=80), tag: str = Form(min_length=1, max_length=80),
              bani: str = Form("", max_length=120), movement: str = Form("", max_length=120),
              video_name: str = Form("", max_length=300), video_time: float = Form(0),
              original: UploadFile = File(), mask: UploadFile = File(), u=Depends(expert)):
    raw, img = read_image(original, "JPEG")
    _, m = read_image(mask, "PNG", img.size)
    with tx() as con:
        old = con.execute("SELECT id FROM poses WHERE client_key=?", (client_key,)).fetchone()
        if old:  # a retry after a dropped connection must not duplicate the pose
            return out(con, old["id"])
        now = time.time()
        pid = con.execute(
            "INSERT INTO poses(client_key,bani,movement,tag,video_name,video_time,width,height,status,touched,created)"
            " VALUES(?,?,?,?,?,?,?,?,'waiting',?,?)",
            (client_key, bani, movement, tag, video_name, video_time, *img.size, now, now)).lastrowid
        pose_dir(pid).mkdir(exist_ok=True)
        (pose_dir(pid) / "original.jpg").write_bytes(raw)
        con.execute("INSERT INTO versions(pose_id,kind,user_id,file,sealed,created) VALUES(?,'ai',?,?,1,?)",
                    (pid, u["id"], write_mask(pid, mask_of(m)), now))
        return out(con, pid)


# ----- queue (cleaner) -----
@app.get("/api/queue")
def queue(u=Depends(user)):
    with tx() as con:
        release_stale(con)
        mine = con.execute(POSE_SQL + "WHERE p.status='cleaning' AND p.assigned_to=? ORDER BY p.touched DESC",
                           (u["id"],)).fetchall()
        waiting = con.execute("SELECT count(*) FROM poses WHERE status='waiting' AND " + AVAILABLE,
                              (u["id"], time.time() - PREFER_S)).fetchone()[0]
        done = con.execute("SELECT count(*) FROM poses WHERE cleaned_by=? AND status IN('review','approved')",
                           (u["id"],)).fetchone()[0]
        return {"mine": [pose_json(p) for p in mine], "waiting": waiting, "done": done}


@app.post("/api/queue/next")
def next_pose(u=Depends(user)):
    with tx() as con:
        release_stale(con)
        n = con.execute("SELECT count(*) FROM poses WHERE status='cleaning' AND assigned_to=?",
                        (u["id"],)).fetchone()[0]
        if n >= MAX_CLAIMS:
            raise HTTPException(409, f"You have {n} images in progress. Finish or give one back first.")
        p = con.execute("SELECT id FROM poses WHERE status='waiting' AND " + AVAILABLE +
                        " ORDER BY preferred_to IS ? DESC, id LIMIT 1",
                        (u["id"], time.time() - PREFER_S, u["id"])).fetchone()
        if not p:
            raise HTTPException(404, "Nothing is waiting right now. Thank you!")
        set_pose(con, p["id"], status="cleaning", assigned_to=u["id"], preferred_to=None)
        return out(con, p["id"])


# ----- one pose -----
@app.get("/api/poses")
def list_poses(u=Depends(expert)):
    with tx() as con:
        release_stale(con)
        return [pose_json(p) for p in con.execute(POSE_SQL + "WHERE p.status<>'deleted' ORDER BY p.id")]


@app.get("/api/poses/{pid}")
def one_pose(pid: int, u=Depends(user)):
    with tx() as con:
        return pose_json(get_pose(con, pid, u))


@app.get("/api/poses/{pid}/{what}.img")
def image(pid: int, what: str, u=Depends(user)):
    with tx() as con:
        get_pose(con, pid, u)
        if what == "original":
            name = "original.jpg"
        elif what == "thumb":
            name = "thumb.png"
        elif what == "mask":
            name = latest(con, pid)["file"]
        elif what == "ai":
            name = con.execute("SELECT file FROM versions WHERE pose_id=? AND kind='ai'", (pid,)).fetchone()["file"]
        else:
            raise HTTPException(404)
        # Read inside the transaction: a concurrent save replaces the file.
        data = (pose_dir(pid) / name).read_bytes()
    return Response(data, media_type="image/jpeg" if what == "original" else "image/png")


@app.put("/api/poses/{pid}/mask")
def save_mask(pid: int, rev: int = Form(), mask: UploadFile = File(), u=Depends(user)):
    _, m = read_image(mask, "PNG")
    old_file = None
    with tx() as con:
        p = get_pose(con, pid, u, rev)
        mine = p["status"] == "cleaning" and p["assigned_to"] == u["id"]
        if not mine and p["status"] not in ("review", "approved"):
            raise HTTPException(409, "Someone else is working on this image.")
        if m.size != (p["width"], p["height"]):
            raise HTTPException(400, "The image size does not match the capture.")
        kind = "clean" if mine else "expert"
        name, now, v = write_mask(pid, mask_of(m)), time.time(), latest(con, pid)
        if v["kind"] == kind and v["user_id"] == u["id"] and not v["sealed"]:
            # Same person, same sitting: the draft is replaced, not piled up.
            con.execute("UPDATE versions SET file=?, created=? WHERE id=?", (name, now, v["id"]))
            old_file = v["file"]
        else:
            con.execute("INSERT INTO versions(pose_id,kind,user_id,file,created) VALUES(?,?,?,?,?)",
                        (pid, kind, u["id"], name, now))
        set_pose(con, pid)
        res = out(con, pid)
    if old_file:
        (pose_dir(pid) / old_file).unlink(missing_ok=True)
    return res


class Act(BaseModel):
    rev: int
    note: str = Field("", max_length=1000)


@app.post("/api/poses/{pid}/{action}")
def act(pid: int, action: str, b: Act, u=Depends(user)):
    with tx() as con:
        p = get_pose(con, pid, u, b.rev)
        st, is_expert = p["status"], u["role"] == "expert"
        mine = st == "cleaning" and p["assigned_to"] == u["id"]
        if action == "done" and mine:
            kw = dict(status="review", assigned_to=None, cleaned_by=u["id"], note="")
        elif action == "take" and is_expert and (st == "waiting" or (st == "cleaning" and not mine)):
            # She cleans this one herself; a helper's draft so far is kept as the starting point.
            kw = dict(status="cleaning", assigned_to=u["id"], preferred_to=None)
        elif action == "giveback" and mine:
            kw = dict(status="waiting", assigned_to=None)
        elif action == "approve" and is_expert and st == "review":
            kw = dict(status="approved")
        elif action == "unapprove" and is_expert and st == "approved":
            kw = dict(status="review")
        elif action == "skip" and is_expert and st == "waiting":
            # She takes it as it is: nobody cleaned this round, so nobody can lose a point for it later.
            kw = dict(status="review", preferred_to=None, cleaned_by=None, note="")
        elif action == "sendback" and is_expert and st in ("review", "approved"):
            c = con.execute("SELECT id FROM users WHERE id=? AND active=1", (p["cleaned_by"],)).fetchone()
            kw = dict(status="waiting", preferred_to=c["id"] if c else None, note=b.note.strip())
        elif action == "delete" and is_expert:
            kw = dict(status="deleted", assigned_to=None)
        else:
            raise HTTPException(409, "That isn't possible right now. Refresh and try again.")
        seal(con, pid)
        set_pose(con, pid, **kw)
        scored = {"done": (u["id"], 1), "sendback": (p["cleaned_by"], -1)}.get(action)
        if scored and scored[0]:
            con.execute("INSERT INTO events(pose_id,user_id,kind,points,created) VALUES(?,?,?,?,?)",
                        (pid, scored[0], action, scored[1], time.time()))
        return out(con, pid)


@app.get("/api/leaderboard")
def leaderboard(days: int = 0, u=Depends(user)):
    """Helpers only: +1 for each image cleaned, -1 for each one sent back. days=0 means all time."""
    since = time.time() - days * 86400 if days > 0 else 0
    rs = rows("SELECT u.id, u.name, coalesce(sum(e.points),0) points, "
              "coalesce(sum(e.kind='done'),0) cleaned, coalesce(sum(e.kind='sendback'),0) sent_back "
              "FROM users u LEFT JOIN events e ON e.user_id=u.id AND e.created>=? "
              "WHERE u.role='cleaner' AND u.active=1 GROUP BY u.id "
              "ORDER BY points DESC, cleaned DESC, u.name COLLATE NOCASE", (since,))
    board, rank = [], 0
    for i, r in enumerate(rs):
        if i == 0 or r["points"] != rs[i - 1]["points"]:
            rank = i + 1
        board.append(dict(rank=rank, name=r["name"], points=r["points"], cleaned=r["cleaned"],
                          sent_back=r["sent_back"], me=r["id"] == u["id"]))
    return board


class Labels(BaseModel):
    bani: str = Field(max_length=120)
    movement: str = Field(max_length=120)
    tag: str = Field(max_length=80)


@app.patch("/api/poses/{pid}")
def relabel(pid: int, b: Labels, u=Depends(expert)):
    with tx() as con:
        p = get_pose(con, pid, u)
        # rev is untouched: a label edit must not invalidate a cleaner's open draft.
        con.execute("UPDATE poses SET bani=?,movement=?,tag=? WHERE id=?",
                    (b.bani.strip(), b.movement.strip(), b.tag.strip() or p["tag"], pid))
        return out(con, pid)


@app.get("/api/poses/{pid}/versions")
def versions(pid: int, u=Depends(expert)):
    return [dict(r) for r in rows(
        "SELECT v.id,v.kind,v.created,u.name FROM versions v LEFT JOIN users u ON u.id=v.user_id "
        "WHERE pose_id=? ORDER BY v.id DESC", (pid,))]


@app.post("/api/poses/{pid}/versions/{vid}/restore")
def restore(pid: int, vid: int, b: Act, u=Depends(expert)):
    with tx() as con:
        p = get_pose(con, pid, u, b.rev)
        v = con.execute("SELECT * FROM versions WHERE id=? AND pose_id=?", (vid, pid)).fetchone()
        if not v or p["status"] not in ("review", "approved"):
            raise HTTPException(409, "That version can't be restored right now.")
        with Image.open(pose_dir(pid) / v["file"]) as m:
            name = write_mask(pid, mask_of(m))
        seal(con, pid)
        con.execute("INSERT INTO versions(pose_id,kind,user_id,file,sealed,created) VALUES(?,'expert',?,?,1,?)",
                    (pid, u["id"], name, time.time()))
        set_pose(con, pid)
        return out(con, pid)


# ---------- pages ----------
EXPERT_PAGES = ("capture", "review", "users")


@app.get("/")
@app.get("/{page}")
def page(request: Request, page: str = ""):
    if page == "login":
        return FileResponse(HERE / "static/login.html")
    if page not in ("", "clean", *EXPERT_PAGES):
        raise HTTPException(404)
    u = session_user(request)
    if not u:
        return RedirectResponse("/login", 303)
    if page == "" or (page in EXPERT_PAGES and u["role"] != "expert"):
        return RedirectResponse("/capture" if u["role"] == "expert" else "/clean", 303)
    return FileResponse(HERE / f"static/{page}.html")


app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")


def create_expert(email, name):
    pin = new_pin()
    with tx() as con:
        con.execute("INSERT INTO users(email,name,role,pin_hash,created) VALUES(?,?,'expert',?,?) "
                    "ON CONFLICT(email) DO UPDATE SET role='expert',active=1,pin_hash=excluded.pin_hash",
                    (norm_email(email), name, hash_pin(pin), time.time()))
    print(f"Expert {email}  PIN: {pin}")


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "create-expert":
        create_expert(sys.argv[2], sys.argv[3])
    else:
        print(__doc__)
