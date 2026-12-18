"""Public website (www.pravaahacfm.com) content editing.

The site is static HTML served by nginx from WEBSITE_DIR (the repo's
``website/`` folder, bind-mounted into this container). The app's Website page
edits productions, videos and gallery photos; on every save we re-render those
three sections between ``<!-- cms:NAME -->`` markers in index.html, so the page
stays fully static (fast, and search engines see the content directly).

Uploaded gallery photos are resized here and written to WEBSITE_DIR/media/
under fresh random names, so Cloudflare's edge cache never serves a stale one.
"""
import html
import html.parser
import io
import os
import re
import secrets
from datetime import date
from pathlib import Path

from PIL import Image, ImageOps

WEBSITE_DIR = Path(os.environ.get("WEBSITE_DIR", "/website"))
MEDIA_DIR = "media"
SIZES = ((1600, ""), (800, "-sm"))  # long-edge limit, filename suffix

_YT_ID = re.compile(r"(?:v=|youtu\.be/|embed/|shorts/)([A-Za-z0-9_-]{11})|^([A-Za-z0-9_-]{11})$")


def youtube_id(value: str) -> str | None:
    """Accepts a full YouTube URL (watch, youtu.be, embed, shorts) or a bare id."""
    m = _YT_ID.search((value or "").strip())
    return (m.group(1) or m.group(2)) if m else None


_IG = re.compile(r"instagram\.com/(?:[A-Za-z0-9_.]+/)?(p|reel|reels|tv)/([A-Za-z0-9_-]+)")


def instagram_url(value: str) -> str | None:
    """Normalises an Instagram post/reel link (any share-link variant, e.g.
    ?img_index=1 or ?igsh=…) to its canonical permalink, or None."""
    m = _IG.search((value or "").strip())
    if not m:
        return None
    kind = "reel" if m.group(1) in ("reel", "reels") else m.group(1)
    return f"https://www.instagram.com/{kind}/{m.group(2)}/"


def _e(text) -> str:
    return html.escape(text or "", quote=True)


def render_works(productions: list, review_counts: dict | None = None) -> str:
    out = []
    for p in productions:
        title = f'<h3>{_e(p["title"])} <em>&mdash; {_e(p["subtitle"])}</em></h3>' if p.get("subtitle") \
            else f'<h3>{_e(p["title"])}</h3>'
        li = f'      <li id="work-{_e(p["id"])}">' if p.get("id") else "      <li>"
        lines = [li, f'        <span class="year">{_e(str(p.get("year") or ""))}</span>', f"        {title}"]
        if p.get("description"):
            lines.append(f'        <p>{_e(p["description"])}</p>')
        if p.get("video_id"):
            label = p.get("video_label") or "Watch excerpt"
            lines.append(f'        <a class="play-link" href="#watch" data-video="{_e(p["video_id"])}">{_e(label)}</a>')
        n = (review_counts or {}).get(p.get("id"), 0)
        if n:
            lines.append(f'        <a class="play-link" href="press?work={_e(p["id"])}">Press ({n})</a>')
        lines.append("      </li>")
        out.append("\n".join(lines))
    return "\n".join(out)


def render_videos(videos: list) -> str:
    return "\n".join(
        f'      <li><button data-video="{_e(v["video_id"])}">{_e(v["title"])}</button></li>' for v in videos
    )


def _size_attrs(rel: str) -> str:
    """width/height of a site image, so the browser reserves its space before
    the lazy image loads — otherwise the page grows mid-scroll and links to
    sections below (Press, Contact) land in the gallery instead."""
    try:
        with Image.open(WEBSITE_DIR / rel) as im:
            return f' width="{im.width}" height="{im.height}"'
    except Exception:
        return ""


def render_gallery(photos: list) -> str:
    return "\n".join(
        f'      <a href="{_e(p["src"])}"><img src="{_e(p["src_sm"])}" alt="{_e(p.get("alt"))}"{_size_attrs(p["src_sm"])} loading="lazy"></a>'
        for p in photos if not p.get("hidden")
    )


def _write_marked(filename: str, sections: dict) -> None:
    """Replaces each <!-- cms:NAME --> section of a site page (atomic replace)."""
    path = WEBSITE_DIR / filename
    page = path.read_text(encoding="utf-8")
    for name, body in sections.items():
        pattern = re.compile(rf"(<!-- cms:{name}\b[^>]*-->\n).*?(\n?<!-- /cms:{name} -->)", re.S)
        if not pattern.search(page):
            raise RuntimeError(f"{filename} is missing the cms:{name} markers")
        page = pattern.sub(lambda m: m.group(1) + body + ("\n" if body else "") + m.group(2).lstrip("\n"), page, count=1)
    tmp = path.with_suffix(".html.tmp")
    tmp.write_text(page, encoding="utf-8")
    os.replace(tmp, path)


def write_sections(content: dict, press: list | None = None) -> None:
    """Re-renders the homepage's Works, Watch, Gallery and Press quotes sections."""
    press = press or []
    counts = {}
    for item in press:
        for pid in item.get("production_ids", []):
            counts[pid] = counts.get(pid, 0) + 1
    _write_marked("index.html", {
        "works": render_works(content.get("productions", []), counts),
        "quotes": render_quotes(press),
        "videos": render_videos(content.get("videos", [])),
        "gallery": render_gallery(content.get("gallery", [])),
    })


def _fmt_date(iso: str | None) -> str:
    try:
        d = date.fromisoformat(iso)
        return f"{d.day} {d.strftime('%B %Y')}"
    except (TypeError, ValueError):
        return ""


def render_archive(entries: list, press: list | None = None) -> str:
    """Past events page: published entries, newest first. Text on the left,
    photos/videos on the right (stacked on phones). Each entry gets its own
    video player scope and its own photo slider."""
    by_entry = {}
    for item in press or []:
        for aid in item.get("archive_ids", []):
            by_entry.setdefault(aid, []).append(item)
    out = []
    for e in entries:
        when = _fmt_date(e.get("date"))
        if e.get("end_date") and e["end_date"] != e.get("date"):
            when = f"{when} – {_fmt_date(e['end_date'])}"
        where = ", ".join(x for x in (e.get("venue"), e.get("city")) if x)
        photos = [p for p in e.get("photos", []) if not p.get("hidden")]
        videos = e.get("videos", [])
        insta = e.get("instagram", [])

        text = ['    <div class="past-text">', f'      <p class="eyebrow">{_e(when)}</p>',
                f'      <h2>{_e(e.get("title"))}</h2>']
        if where:
            text.append(f'      <p class="where">{_e(where)}</p>')
        if e.get("description"):
            text.append(f'      <p class="prose-text">{_e(e["description"])}</p>')
        coverage = by_entry.get(str(e.get("_id")), [])
        if coverage:
            text += ['      <div class="in-press">', '        <p class="eyebrow">In the press</p>', '        <ul>']
            for item in coverage:
                text.append(f'          <li>{_press_ref(item)}</li>')
            text += ['        </ul>', '      </div>']

        media = []
        if photos:
            media += ['      <div class="gallery">', render_gallery(photos), '      </div>',
                      '      <p class="gallery-count" aria-hidden="true"></p>']
        if videos:
            media += ['      <div class="player" hidden>', '        <div class="player-frame"></div>',
                      '        <p class="player-title"></p>', '      </div>', '      <ul class="videos">',
                      render_videos(videos), '      </ul>',
                      '      <p class="gallery-count" aria-hidden="true"></p>']
        if insta and media:
            # Alongside photos/videos, posts stay tap-to-open links (site.js
            # embeds them inline) rather than tall cards competing with them.
            links = [f'<a class="insta-link" href="{_e(u)}" data-insta="{_e(u)}" target="_blank" rel="noopener">'
                     f'Instagram{f" {i}" if len(insta) > 1 else ""}</a>' for i, u in enumerate(insta, 1)]
            text.append(f'      <p class="insta-links">{" ".join(links)}</p>')
        elif insta:
            # No photos or videos: the posts are the media. Official embeds,
            # loaded by site.js only when scrolled near — until then (or if
            # Instagram is blocked) each is a plain link.
            media.append('      <div class="insta-row">')
            for url in insta:
                media.append(f'        <div class="insta-card" data-insta="{_e(url)}"><a href="{_e(url)}" target="_blank" rel="noopener">View on Instagram</a></div>')
            media.append('      </div>')
        text.append('    </div>')

        anchor = f' id="ev-{_e(str(e["_id"]))}"' if e.get("_id") else ""
        lines = [f'  <article class="past{" split" if media else ""}"{anchor} data-player-scope>', *text]
        if media:
            lines += ['    <div class="past-media">', *media, '    </div>']
        lines.append('  </article>')
        out.append("\n".join(lines))
    if not out:
        return '  <p class="center past-empty">Nothing here yet.</p>'
    return "\n".join(out)


def write_archive(entries: list, press: list | None = None) -> None:
    _write_marked("past-events.html", {"archive": render_archive(entries, press)})


def save_photo(data: bytes) -> dict:
    """Resizes an uploaded photo to the site's two sizes. Returns its gallery entry paths."""
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    except Exception:
        raise ValueError("That file isn't a photo we can read (JPEG, PNG or WebP)")
    (WEBSITE_DIR / MEDIA_DIR).mkdir(exist_ok=True)
    name = secrets.token_hex(8)
    paths = {}
    for limit, suffix in SIZES:
        copy = img.copy()
        copy.thumbnail((limit, limit), Image.LANCZOS)
        rel = f"{MEDIA_DIR}/{name}{suffix}.jpg"
        copy.save(WEBSITE_DIR / rel, "JPEG", quality=82, optimize=True, progressive=True)
        paths["src_sm" if suffix else "src"] = rel
    return paths


def delete_photo_files(photo: dict) -> None:
    """Removes an uploaded photo's files. Photos from the original site (img/)
    are left on disk — only media/ uploads are ours to delete."""
    for key in ("src", "src_sm"):
        rel = photo.get(key) or ""
        if rel.startswith(f"{MEDIA_DIR}/") and "/" not in rel[len(MEDIA_DIR) + 1:]:
            (WEBSITE_DIR / rel).unlink(missing_ok=True)


# --------------- Press coverage -----------------
# Articles about her work (links and/or scanned clippings), each optionally
# tagged to past events and productions. Rendered on press.html (all of them,
# grouped by year), the homepage Press quotes (featured ones), the Works list
# ("Press (n)") and each tagged past event ("In the press").

def _fmt_press_date(value: str | None) -> str:
    """Press dates are a full ISO date, or just a year for old clippings."""
    if value and len(value) == 4 and value.isdigit():
        return value
    return _fmt_date(value)


def _press_id(item: dict) -> str:
    return str(item.get("_id") or item.get("id") or "")


def _press_link(item: dict) -> str | None:
    """Where the article can be read: the original, or the archived copy
    once she's marked the original as gone."""
    if item.get("url") and not item.get("url_dead"):
        return item["url"]
    return item.get("archive_url") or None


def _bare_quote(text: str | None) -> str:
    return (text or "").strip().strip("\"“”'‘’ ").strip()


def _press_ref(item: dict) -> str:
    """One line for a past event's "In the press" list."""
    href = _press_link(item)
    label = _e(item.get("headline") or item.get("publication"))
    link = (f'<a href="{_e(href)}" target="_blank" rel="noopener">{label}</a>' if href
            else f'<a href="press#press-{_e(_press_id(item))}">{label}</a>')
    year = (item.get("date") or "")[:4]
    source = ", ".join(x for x in (item.get("publication") if item.get("headline") else None, year) if x)
    return f'{link}{f" <span>{_e(source)}</span>" if source else ""}'


def render_quotes(press: list) -> str:
    """Homepage Press: featured articles that have a pull quote."""
    out = []
    for item in press:
        quote = _bare_quote(item.get("quote"))
        if not (item.get("featured") and quote):
            continue
        pub = f'<i>{_e(item.get("publication"))}</i>'
        href = _press_link(item)
        if href:
            pub = f'<a href="{_e(href)}" target="_blank" rel="noopener">{pub}</a>'
        cite = ", ".join(x for x in (_e(item.get("author")), pub, _e((item.get("date") or "")[:4])) if x)
        out.append(f"      <blockquote>\n        <p>&ldquo;{_e(quote)}&rdquo;</p>\n        <cite>{cite}</cite>\n      </blockquote>")
    return "\n".join(out)


def render_press(press: list, events: dict, works: dict) -> str:
    """The /press page: a filter by production, then articles grouped by year.
    ``events`` / ``works`` map ids of published past events / shown
    productions to their titles; tags to anything else are left off."""
    counts = {}
    for item in press:
        for pid in item.get("production_ids", []):
            if pid in works:
                counts[pid] = counts.get(pid, 0) + 1
    out = []
    if counts:
        chips = ['    <a href="press" data-work="" aria-current="true">All</a>']
        for pid, title in works.items():
            if pid in counts:
                chips.append(f'    <a href="press?work={_e(pid)}" data-work="{_e(pid)}">{_e(title)} <span>{counts[pid]}</span></a>')
        out += ['  <nav class="press-filter" aria-label="Show press for one production">', *chips, '  </nav>']

    year = None
    for item in press:
        y = (item.get("date") or "")[:4]
        if y != year:
            if year is not None:
                out.append('  </div>')
            out += ['  <div class="press-year">', f'    <h2 class="press-year-head">{_e(y)}</h2>']
            year = y
        pid = _press_id(item)
        tagged = [w for w in item.get("production_ids", []) if w in works]
        clips = [c for c in item.get("clippings", []) if item.get("show_clippings")]
        meta = " · ".join(_e(x) for x in (item.get("publication"), _fmt_press_date(item.get("date"))) if x)
        lines = [f'    <article class="press-item{" has-clips" if clips else ""}" id="press-{_e(pid)}" data-works="{_e(" ".join(tagged))}">',
                 '      <div class="press-body">', f'        <p class="eyebrow">{meta}</p>']
        href = _press_link(item)
        if item.get("headline"):
            h = _e(item["headline"])
            lines.append(f'        <h3><a href="{_e(href)}" target="_blank" rel="noopener">{h}</a></h3>' if href else f'        <h3>{h}</h3>')
        if item.get("author"):
            lines.append(f'        <p class="press-by">{_e(item["author"])}</p>')
        quote = _bare_quote(item.get("quote"))
        if quote:
            lines.append(f'        <blockquote><p>&ldquo;{_e(quote)}&rdquo;</p></blockquote>')
        about = [f'<a href="past-events#ev-{_e(a)}">{_e(events[a])}</a>' for a in item.get("archive_ids", []) if a in events]
        about += [f'<a href="/#work-{_e(w)}">{_e(works[w])}</a>' for w in tagged]
        if about:
            lines.append(f'        <p class="press-about">About {" · ".join(about)}</p>')
        links = []
        if item.get("url") and not item.get("url_dead"):
            links.append(f'<a class="chip-link" href="{_e(item["url"])}" target="_blank" rel="noopener">Read the article &#x2197;</a>')
        if item.get("archive_url"):
            label = "Read archived copy" if not links else "Archived copy"
            links.append(f'<a class="chip-link" href="{_e(item["archive_url"])}" target="_blank" rel="noopener">{label} &#x2197;</a>')
        if links:
            lines.append(f'        <p class="press-links">{" ".join(links)}</p>')
        lines.append('      </div>')
        if clips:
            alt = _e(f'Clipping: {item.get("headline") or item.get("publication") or "article"}')
            lines.append('      <div class="press-clips">')
            for c in clips:
                if c.get("kind") == "pdf":
                    lines.append(f'        <a class="press-pdf" href="{_e(c["src"])}" target="_blank" rel="noopener">PDF clipping</a>')
                else:
                    lines.append(f'        <a href="{_e(c["src"])}" data-lightbox data-alt="{alt}"><img src="{_e(c["src_sm"])}" alt="{alt}" loading="lazy"></a>')
            lines.append('      </div>')
        lines.append('    </article>')
        out += lines
    if year is not None:
        out.append('  </div>')
    if not press:
        return '  <p class="center past-empty">Nothing here yet.</p>'
    return "\n".join(out)


def write_press(press: list, events: dict, works: dict) -> None:
    _write_marked("press.html", {"press": render_press(press, events, works)})


def save_clipping(data: bytes) -> dict:
    """A scanned clipping: a photo (resized like gallery photos) or a PDF (kept as is)."""
    if data[:5] == b"%PDF-":
        (WEBSITE_DIR / MEDIA_DIR).mkdir(exist_ok=True)
        rel = f"{MEDIA_DIR}/{secrets.token_hex(8)}.pdf"
        (WEBSITE_DIR / rel).write_bytes(data)
        return {"src": rel, "src_sm": None, "kind": "pdf"}
    try:
        return {**save_photo(data), "kind": "image"}
    except ValueError:
        raise ValueError("That file isn't a photo or PDF we can read")


# Filling in an article's details from its link, and finding/making a Wayback
# Machine copy so the coverage survives the newspaper moving or deleting it.
_UA = "Mozilla/5.0 (compatible; PravaahaSite/1.0; +https://www.pravaahacfm.com)"


class _MetaParser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta, self.title, self.ld = {}, "", []
        self._in = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta":
            key = (a.get("property") or a.get("name") or a.get("itemprop") or "").lower()
            if key and a.get("content") and key not in self.meta:
                self.meta[key] = a["content"].strip()
        elif tag == "title":
            self._in = "title"
        elif tag == "script" and (a.get("type") or "").lower() == "application/ld+json":
            self._in = "ld"
            self.ld.append("")

    def handle_endtag(self, tag):
        if tag in ("title", "script"):
            self._in = None

    def handle_data(self, data):
        if self._in == "title":
            self.title += data
        elif self._in == "ld":
            self.ld[-1] += data


def _ld_objects(blobs: list) -> list:
    import json
    out = []
    for raw in blobs:
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        stack = [data]
        while stack:
            d = stack.pop()
            if isinstance(d, list):
                stack += d
            elif isinstance(d, dict):
                out.append(d)
                if "@graph" in d:
                    stack.append(d["@graph"])
    return out


def _name(value) -> str | None:
    if isinstance(value, list):
        value = value[0] if value else None
    if isinstance(value, dict):
        value = value.get("name")
    return value.strip() if isinstance(value, str) and value.strip() and not value.startswith("http") else None


def _public_http_url(url: str) -> str:
    """Only fetch public http(s) addresses — never the server's own network."""
    import ipaddress
    import socket
    from urllib.parse import urlparse
    u = urlparse((url or "").strip())
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError("That doesn't look like a web link (it should start with https://)")
    try:
        addrs = {i[4][0] for i in socket.getaddrinfo(u.hostname, None)}
    except OSError:
        raise ValueError("Couldn't find that website — please check the link")
    if any(not ipaddress.ip_address(a.split("%")[0]).is_global for a in addrs):
        raise ValueError("That link isn't a public website")
    return u.geturl()


def parse_article_meta(page: str, url: str) -> dict:
    from urllib.parse import urlparse
    p = _MetaParser()
    try:
        p.feed(page)
    except Exception:
        pass
    m = p.meta
    article = next((d for d in _ld_objects(p.ld) if "headline" in d or "datePublished" in d), {})
    publication = (m.get("og:site_name") or _name(article.get("publisher"))
                   or (urlparse(url).hostname or "").removeprefix("www."))
    headline = (m.get("og:title") or m.get("twitter:title") or article.get("headline") or p.title or "").strip()
    for sep in (" | ", " - ", " – ", " — "):  # "Headline | The Hindu"
        if publication and headline.endswith(f"{sep}{publication}"):
            headline = headline[: -len(sep + publication)]
    published = (m.get("article:published_time") or article.get("datePublished") or m.get("datepublished")
                 or m.get("pubdate") or m.get("date") or "")
    try:
        published = date.fromisoformat(str(published)[:10]).isoformat()
    except ValueError:
        published = None
    author = _name(article.get("author")) or _name(m.get("author")) or _name(m.get("article:author"))
    return {"headline": html.unescape(headline) or None, "publication": html.unescape(publication) or None,
            "author": html.unescape(author) if author else None, "date": published}


async def fetch_article_meta(url: str) -> dict:
    import httpx
    from urllib.parse import urljoin
    async with httpx.AsyncClient(timeout=15, headers={"User-Agent": _UA}) as client:
        try:
            for _ in range(6):  # follow redirects by hand so each hop is checked first
                url = _public_http_url(url)
                async with client.stream("GET", url) as r:
                    if r.is_redirect and r.headers.get("location"):
                        url = urljoin(url, r.headers["location"])
                        continue
                    if r.status_code >= 400:
                        raise ValueError(f"The newspaper's site answered with an error ({r.status_code}) — fill the details in by hand")
                    body = b""
                    async for chunk in r.aiter_bytes():
                        body += chunk
                        if len(body) > 3_000_000:
                            break
                    return parse_article_meta(body.decode(r.encoding or "utf-8", errors="replace"), url)
            raise ValueError("That link redirects too many times — fill the details in by hand")
        except httpx.HTTPError:
            raise ValueError("Couldn't reach that page — fill the details in by hand")


async def wayback_copy(url: str) -> str | None:
    """A Wayback Machine snapshot of ``url``: an existing one if there is,
    otherwise asks the Wayback Machine to save the page now (slow — run it in
    the background). None if neither worked."""
    import httpx
    async with httpx.AsyncClient(timeout=90, follow_redirects=True, headers={"User-Agent": _UA}) as client:
        try:
            r = await client.get("https://archive.org/wayback/available", params={"url": url})
            snap = (r.json().get("archived_snapshots") or {}).get("closest") or {}
            if snap.get("available") and snap.get("url"):
                return snap["url"].replace("http://", "https://", 1)
            r = await client.get(f"https://web.archive.org/save/{url}")
            final = str(r.url)
            if r.status_code < 400 and re.match(r"https://web\.archive\.org/web/\d{14}", final):
                return final
            loc = r.headers.get("content-location")
            if loc and loc.startswith("/web/"):
                return f"https://web.archive.org{loc}"
        except (httpx.HTTPError, ValueError):
            pass
    return None
