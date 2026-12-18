"""Press coverage rendering (services/website.py) — pure functions, no server needed."""
from services import website as w

EV = "65aa00000000000000000001"
WORK = "65bb00000000000000000002"

ITEMS = [
    {"_id": "p1", "headline": "Wings on her feet", "publication": "The Hindu", "author": "Rupa Srikanth",
     "date": "2022-12-20", "url": "https://www.thehindu.com/a", "archive_url": "https://web.archive.org/web/20221220000000/x",
     "quote": "“It looked like Lakshmi had wings.”", "featured": True, "show_clippings": True,
     "archive_ids": [EV], "production_ids": [WORK],
     "clippings": [{"src": "media/a.jpg", "src_sm": "media/a-sm.jpg", "kind": "image"}, {"src": "media/b.pdf", "src_sm": None, "kind": "pdf"}]},
    {"_id": "p2", "headline": None, "publication": "Daijiworld, Mangalore", "date": "2009",
     "quote": "Rasikas <b>", "featured": True, "archive_ids": ["unknown"], "production_ids": [],
     "clippings": [{"src": "media/c.jpg", "src_sm": "media/c-sm.jpg", "kind": "image"}], "show_clippings": False},
    {"_id": "p3", "headline": "Dead link", "publication": "SMH", "date": "2014-03-01", "url": "https://smh.com/x",
     "url_dead": True, "archive_url": "https://web.archive.org/web/2014/x", "featured": False, "quote": "Not featured"},
]


def test_quotes_only_featured_with_link_and_escaped():
    out = w.render_quotes(ITEMS)
    assert out.count("<blockquote>") == 2
    assert "&ldquo;It looked like Lakshmi had wings.&rdquo;" in out  # her own quote marks not doubled
    assert 'Rupa Srikanth, <a href="https://www.thehindu.com/a"' in out and ", 2022</cite>" in out
    assert "Rasikas &lt;b&gt;" in out
    assert "Not featured" not in out


def test_press_page_groups_tags_and_clippings():
    out = w.render_press(ITEMS, {EV: "Rāvaṇa — Chennai"}, {WORK: "Rāvaṇa"})
    assert out.count('class="press-year"') == 3
    assert f'href="press?work={WORK}"' in out and "Rāvaṇa <span>1</span>" in out
    assert f'href="past-events#ev-{EV}"' in out and f'href="/#work-{WORK}"' in out
    assert f'data-works="{WORK}"' in out
    assert "media/a-sm.jpg" in out and "PDF clipping" in out
    assert "media/c-sm.jpg" not in out  # clippings kept private unless show_clippings
    assert "unknown" not in out  # tags to unpublished events are left off
    assert 'Read archived copy' in out and "https://smh.com/x" not in out  # dead original replaced
    assert "The Hindu · 20 December 2022" in out and "Daijiworld, Mangalore · 2009" in out


def test_archive_in_the_press_and_anchor():
    entry = {"_id": EV, "title": "Rāvaṇa", "date": "2022-12-18", "photos": [], "videos": [], "instagram": []}
    out = w.render_archive([entry], ITEMS)
    assert f'id="ev-{EV}"' in out
    assert 'In the press' in out and 'href="https://www.thehindu.com/a"' in out and "<span>The Hindu, 2022</span>" in out


def test_works_review_count():
    out = w.render_works([{"id": WORK, "title": "Rāvaṇa", "year": "2020"}], {WORK: 2})
    assert f'id="work-{WORK}"' in out and f'href="press?work={WORK}">Press (2)</a>' in out


def test_parse_article_meta():
    page = """<html><head><title>Ignored</title>
    <meta property="og:title" content="A dancer with wings | The Hindu">
    <meta property="og:site_name" content="The Hindu">
    <meta property="article:published_time" content="2022-12-20T10:00:00+05:30">
    <script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","headline":"x","author":[{"name":"Rupa Srikanth"}]}]}</script>
    </head></html>"""
    meta = w.parse_article_meta(page, "https://www.thehindu.com/a")
    assert meta == {"headline": "A dancer with wings", "publication": "The Hindu", "author": "Rupa Srikanth", "date": "2022-12-20"}
    bare = w.parse_article_meta("<title>Only a title</title>", "https://www.daijiworld.com/x")
    assert bare["publication"] == "daijiworld.com" and bare["headline"] == "Only a title" and bare["date"] is None


def test_public_url_guard():
    import pytest
    for bad in ("ftp://x.com/a", "http://127.0.0.1/x", "http://localhost:8001/api", "http://169.254.169.254/"):
        with pytest.raises(ValueError):
            w._public_http_url(bad)
