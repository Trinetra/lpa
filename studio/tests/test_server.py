"""API tests. Run:  python -m pytest studio/tests/test_server.py"""
import io, os, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.environ["ADAVU_DATA"] = tempfile.mkdtemp()
sys.path.insert(0, str(Path(__file__).parents[1]))
import pytest
import server as s
from fastapi.testclient import TestClient
from PIL import Image

H = {"x-adavu": "1"}


def img(fmt, size=(64, 48), v=0):
    b = io.BytesIO()
    Image.new("RGB", size, (v, v, v)).save(b, fmt)
    return b.getvalue()


def signin(email, pin):
    c = TestClient(s.app, headers=H)
    assert c.post("/api/login", json={"email": email, "pin": pin}).status_code == 200
    return c


@pytest.fixture
def env():
    with s.tx() as con:
        for t in ("events", "versions", "poses", "sessions", "failures", "users"):
            con.execute("DELETE FROM " + t)
        con.execute("INSERT INTO users(email,name,role,pin_hash,created) VALUES('e@x.in','Exp','expert',?,0)",
                    (s.hash_pin("111111"),))
    e = signin("e@x.in", "111111")
    cs = []
    for n in "ab":
        r = e.post("/api/users", json={"email": f"{n}@x.in", "name": n}).json()
        cs.append(signin(r["email"], r["pin"]))
    return e, *cs


def send(e, key="key-00001"):
    return e.post("/api/poses", data={"client_key": key, "tag": "8a"},
                  files={"original": img("JPEG", v=200), "mask": img("PNG", v=255)})


def put(c, p, v=7):
    return c.put(f"/api/poses/{p['id']}/mask", data={"rev": p["rev"]}, files={"mask": img("PNG", v=v)})


def do(c, p, a, **kw):
    return c.post(f"/api/poses/{p['id']}/{a}", json={"rev": p["rev"], **kw})


def claim(c):
    return c.post("/api/queue/next").json()


def px(c, pid, what="mask"):
    r = c.get(f"/api/poses/{pid}/{what}.img")
    return Image.open(io.BytesIO(r.content)).convert("L").getpixel((3, 3))


def test_full_cycle(env):
    e, a, b = env
    assert send(e).status_code == 200
    p = put(a, put(a, claim(a), 7).json(), 9).json()
    p = do(a, p, "done").json()
    assert p["status"] == "review" and px(e, p["id"]) == 9
    p = do(e, p, "sendback", note="fix hand").json()
    assert b.post("/api/queue/next").status_code == 404  # held for a
    assert b.get("/api/queue").json()["waiting"] == 0
    p = claim(a)
    assert p["note"] == "fix hand"
    p = do(a, put(a, p, 20).json(), "done").json()
    p = do(e, put(e, p, 30).json(), "approve").json()
    assert p["status"] == "approved"
    vs = e.get(f"/api/poses/{p['id']}/versions").json()
    assert [v["kind"] for v in vs] == ["expert", "clean", "clean", "ai"]  # drafts collapse, submissions don't
    r = e.post(f"/api/poses/{p['id']}/versions/{vs[2]['id']}/restore", json={"rev": p["rev"]})
    assert r.status_code == 200 and px(e, p["id"]) == 9 and px(e, p["id"], "ai") == 255
    assert len(list(s.pose_dir(p["id"]).iterdir())) == 5 + 2  # masks + original + thumb, no strays


def test_isolation(env):
    e, a, b = env
    send(e)
    p = claim(a)
    for path in ("", "/mask.img", "/original.img", "/thumb.img"):
        assert a.get(f"/api/poses/{p['id']}{path}").status_code == 200
        assert b.get(f"/api/poses/{p['id']}{path}").status_code == 404
    assert put(b, p).status_code == 404 and do(b, p, "done").status_code == 404
    assert do(a, p, "approve").status_code == 409 and do(a, p, "delete").status_code == 409
    for u in ("/api/users", "/api/poses", f"/api/poses/{p['id']}/versions"):
        assert a.get(u).status_code == 403
    assert send(a, "key-00002").status_code == 403
    assert put(e, p).status_code == 409  # the expert can't clobber a cleaner's work
    p2 = do(a, p, "done").json()
    assert a.get(f"/api/poses/{p['id']}/original.img").status_code == 404 and put(a, p2).status_code == 404
    anon = TestClient(s.app, headers=H)
    assert anon.get("/api/queue").status_code == 401
    assert a.get("/review", follow_redirects=False).headers["location"] == "/clean"
    assert TestClient(s.app).post("/api/logout").status_code == 400  # no cross-site header


def test_stale_rev(env):
    e, a, _ = env
    send(e)
    p = claim(a)
    assert put(a, p).status_code == 200 and put(a, p).status_code == 409


def test_no_double_claim(env):
    e, a, b = env
    for i in range(6):
        send(e, f"key-{i:05}")
    with ThreadPoolExecutor(8) as ex:
        rs = list(ex.map(lambda i: (a, b)[i % 2].post("/api/queue/next"), range(8)))
    got = [r.json()["id"] for r in rs if r.status_code == 200]
    assert len(got) == len(set(got)) == 6


def test_retry_is_idempotent(env):
    e, *_ = env
    assert send(e).json()["id"] == send(e).json()["id"] and len(e.get("/api/poses").json()) == 1


def test_abandoned_claim_released_with_draft(env):
    e, a, b = env
    send(e)
    p = claim(a)
    put(a, p, 77)
    with s.tx() as con:
        con.execute("UPDATE poses SET touched=?", (time.time() - s.CLAIM_S - 1,))
    q = claim(b)
    assert q["id"] == p["id"] and px(b, p["id"]) == 77


def test_sentback_opens_to_all_after_wait(env):
    e, a, b = env
    send(e)
    do(e, do(a, claim(a), "done").json(), "sendback")
    with s.tx() as con:
        con.execute("UPDATE poses SET touched=?", (time.time() - s.PREFER_S - 1,))
    assert b.post("/api/queue/next").status_code == 200


def test_remove_and_reset(env):
    e, a, b = env
    send(e)
    claim(a)
    us = {u["name"]: u for u in e.get("/api/users").json()}
    e.delete(f"/api/users/{us['a']['id']}")
    assert a.get("/api/me").status_code == 401 and b.post("/api/queue/next").status_code == 200
    e.post(f"/api/users/{us['b']['id']}/pin")
    assert b.get("/api/me").status_code == 401
    assert e.delete(f"/api/users/{us['Exp']['id']}").status_code == 400
    assert e.post("/api/users", json={"email": "", "name": "q"}).status_code == 400


def test_lockout(env):
    c = TestClient(s.app, headers=H)
    codes = [c.post("/api/login", json={"email": "a@x.in", "pin": "000"}).status_code for _ in range(6)]
    assert codes == [401] * 5 + [429]
    assert c.post("/api/login", json={"email": "e@x.in", "pin": "111111"}).status_code == 200


def test_bad_uploads(env):
    e, *_ = env

    def up(o, m):
        return e.post("/api/poses", data={"client_key": "key-99999", "tag": "x"},
                      files={"original": o, "mask": m}).status_code
    assert up(b"<svg/>", img("PNG")) == 400
    assert up(img("JPEG"), img("PNG", (10, 10))) == 400
    assert up(img("PNG"), img("PNG")) == 400
    assert up(img("JPEG", (5000, 4100)), img("PNG")) == 413


def test_change_pin(env):
    e, a, b = env
    me = a.get("/api/me").json()
    other = signin(me["email"], _pin_of(a))  # second session for the same helper
    assert a.post("/api/me/pin", json={"old": "000000", "new": "4826"}).status_code == 400
    for weak in ("12", "1111", "1234", "9876", "12ab"):
        assert a.post("/api/me/pin", json={"old": _pin_of(a), "new": weak}).status_code == 400
    assert a.post("/api/me/pin", json={"old": _pin_of(a), "new": "482613"}).status_code == 200
    assert a.get("/api/me").status_code == 200           # this session stays
    assert other.get("/api/me").status_code == 401       # other sessions end
    signin(me["email"], "482613")
    assert TestClient(s.app, headers=H).post("/api/login", json={"email": me["email"], "pin": _pin_of(a)}).status_code == 401
    # guessing the current PIN here counts against the same lock as the login page
    for _ in range(5):
        a.post("/api/me/pin", json={"old": "999999", "new": "482614"})
    assert a.post("/api/me/pin", json={"old": "482613", "new": "482614"}).status_code == 429


PINS = {}


def _pin_of(c):
    return PINS[c.get("/api/me").json()["email"]]


@pytest.fixture(autouse=True)
def mailbox(monkeypatch):
    box = []

    class Resp:
        def __enter__(self): return self
        def __exit__(self, *a): pass
        def read(self): return b"{}"

    def fake(req, timeout):
        m = __import__("json").loads(req.data)
        if "fail" in m["to"][0]:
            raise s.urllib.error.URLError("down")
        box.append(m)
        return Resp()
    monkeypatch.setattr(s, "MAIL_KEY", "k")
    monkeypatch.setattr(s, "MAIL_FROM", "studio@example.org")
    monkeypatch.setattr(s.urllib.request, "urlopen", fake)
    monkeypatch.setattr(s.time, "sleep", lambda x: None)
    orig = TestClient.post

    def remember(self, url, *a, **kw):  # note each PIN the tests are given
        r = orig(self, url, *a, **kw)
        if r.status_code == 200 and isinstance(r.json(), dict) and "pin" in r.json():
            PINS[r.json()["email"]] = r.json()["pin"]
        return r
    monkeypatch.setattr(TestClient, "post", remember)
    return box


def test_email(env, mailbox):
    e, a, b = env
    r = e.post("/api/users", json={"email": "c@x.in", "name": "C <b>", "send": True}).json()
    m = mailbox[-1]
    assert r["email_error"] is None and m["to"] == ["c@x.in"] and m["reply_to"] == "e@x.in"
    assert r["pin"] in m["html"] and "C &lt;b&gt;" in m["html"] and "<b>C" not in m["html"]
    assert m["from"] == "Exp via Adavu Studio <studio@example.org>"
    n = len(mailbox)
    e.post("/api/users", json={"email": "d@x.in", "name": "D"})
    assert len(mailbox) == n                                  # not asked to send
    uid = {u["email"]: u["id"] for u in e.get("/api/users").json()}
    r = e.post(f"/api/users/{uid['c@x.in']}/pin", json={"send": True}).json()
    assert "new Adavu Studio PIN" in mailbox[-1]["subject"] and r["pin"] in mailbox[-1]["html"]
    assert "pin" in e.post(f"/api/users/{uid['d@x.in']}/pin").json()   # old clients send no body
    r = e.post("/api/users", json={"email": "fail@x.in", "name": "F", "send": True})
    assert r.status_code == 200 and r.json()["email_error"] and r.json()["pin"]   # account made anyway
    n = len(mailbox)
    r = e.post("/api/mail", json={"to": [uid["a@x.in"], uid["b@x.in"], uid["e@x.in"]], "subject": "New <poses>",
                                  "message": "Hello\n<script>x</script>"}).json()
    assert r == {"sent": 2, "failed": []}                     # the expert isn't a helper
    got = mailbox[n:]
    assert sorted(x["to"][0] for x in got) == ["a@x.in", "b@x.in"] and all(len(x["to"]) == 1 for x in got)
    assert "&lt;script&gt;" in got[0]["html"] and "<script>" not in got[0]["html"] and "Hello<br>" in got[0]["html"]
    fid = [u["id"] for u in e.get("/api/users").json() if u["email"] == "fail@x.in"][0]
    assert e.post("/api/mail", json={"to": [uid["a@x.in"], fid], "subject": "s", "message": "m"}).json() == {"sent": 1, "failed": ["F"]}
    assert a.post("/api/mail", json={"to": [uid["b@x.in"]], "subject": "s", "message": "m"}).status_code == 403
    assert e.get("/api/me").json()["mail"] is True


def test_leaderboard(env):
    e, a, b = env
    for i in range(4):
        send(e, f"key-{i:05}")
    for c in (a, a, b):
        do(c, claim(c), "done")
    board = lambda c, days=0: [(r["name"], r["points"], r["rank"], r["me"]) for r in
                               c.get("/api/leaderboard", params={"days": days}).json()]
    assert board(a) == [("a", 2, 1, True), ("b", 1, 2, False)]
    p = e.get("/api/poses").json()
    p = [x for x in p if x["status"] == "review"]
    do(e, p[0], "sendback", note="redo")  # a's
    assert board(b) == [("a", 1, 1, False), ("b", 1, 1, True)]  # tie shares a rank
    q = do(a, claim(a), "done").json()
    assert q["id"] == p[0]["id"] and board(e)[0][:2] == ("a", 2)  # redoing it wins the point back
    w = e.get(f"/api/poses/{q['id']}").json()
    w = do(e, do(e, w, "sendback").json(), "skip").json()  # she takes it as is
    assert w["status"] == "review" and do(e, w, "sendback").status_code == 200
    assert board(e)[0][:2] == ("a", 1)  # only the first send-back cost a point
    with s.tx() as con:
        con.execute("UPDATE events SET created=0 WHERE user_id=(SELECT id FROM users WHERE name='b')")
    assert ("b", 0) in [r[:2] for r in board(a, days=7)]
    us = {u["name"]: u for u in e.get("/api/users").json()}
    assert (us["a"]["points"], us["a"]["sent_back"]) == (1, 2)
    assert "Exp" not in [r[0] for r in board(a)] and "email" not in a.get("/api/leaderboard").json()[0]


def test_expert_cleans_herself(env):
    e, a, b = env
    send(e); send(e, "key-00002")
    p = do(e, e.get("/api/poses").json()[0], "take").json()
    assert p["status"] == "cleaning" and p["assigned_name"] == "Exp"
    assert b.get("/api/queue").json()["waiting"] == 1  # it's off the helpers' list
    assert do(e, p, "take").status_code == 409  # already hers
    p = put(e, p, 40).json()
    assert e.get(f"/api/poses/{p['id']}/versions").json()[0]["kind"] == "clean"
    p = do(e, do(e, p, "done").json(), "approve").json()
    assert p["status"] == "approved" and p["cleaned_name"] == "Exp" and px(e, p["id"]) == 40
    assert "Exp" not in [r["name"] for r in a.get("/api/leaderboard").json()]
    # taking over a helper's image keeps their draft and shuts them out
    q = put(a, claim(a), 55).json()
    q2 = do(e, e.get(f"/api/poses/{q['id']}").json(), "take").json()
    assert q2["assigned_name"] == "Exp" and px(e, q["id"]) == 55
    assert put(a, q).status_code == 404 and a.get("/api/queue").json()["mine"] == []
    assert do(e, q2, "giveback").json()["status"] == "waiting"
    assert do(a, claim(a), "take").status_code == 409  # helpers can't grab specific images
