// Nav goes solid once you scroll past the top of the hero.
const nav = document.querySelector(".nav");
// ☰ menu on phones: opens the section links full-screen; picking one closes it.
const navToggle = nav.querySelector(".nav-toggle");
const setMenu = (open) => {
  nav.classList.toggle("open", open);
  document.body.classList.toggle("menu-open", open);
  navToggle.setAttribute("aria-expanded", String(open));
};
navToggle.addEventListener("click", () => setMenu(!nav.classList.contains("open")));
nav.querySelectorAll("nav a").forEach((a) => a.addEventListener("click", () => setMenu(false)));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });

// Light / dark switch. Dark is the default; the choice is remembered on this
// device (the inline script in <head> applies it before first paint).
const themeBtn = document.querySelector(".theme-toggle");
const themeMeta = document.querySelector('meta[name="theme-color"]');
const applyTheme = (light) => {
  if (light) document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  const next = light ? "dark" : "light";
  themeBtn.setAttribute("aria-label", `Switch to ${next} mode`);
  themeBtn.querySelector(".theme-label").textContent = `${next[0].toUpperCase()}${next.slice(1)} mode`;
  themeMeta.content = light ? "#f6f1e9" : "#0b0908";
  try { localStorage.setItem("theme", light ? "light" : "dark"); } catch (e) {}
};
applyTheme(document.documentElement.dataset.theme === "light");
themeBtn.addEventListener("click", () => applyTheme(document.documentElement.dataset.theme !== "light"));
const onScroll = () => nav.classList.toggle("solid", window.scrollY > 40 || document.body.classList.contains("subpage"));
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

// Videos: YouTube thumbnails as backgrounds; clicking loads the embed into
// the player of the same [data-player-scope] (the homepage Watch section, or
// one past event). Nothing from YouTube loads until someone clicks.
function play(scope, id) {
  const player = scope.querySelector(".player");
  const buttons = scope.querySelectorAll(".videos button");
  const btn = scope.querySelector(`.videos button[data-video="${id}"]`);
  const iframe = document.createElement("iframe");
  iframe.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
  iframe.title = btn ? btn.textContent : "Video";
  iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  iframe.allowFullscreen = true;
  player.querySelector(".player-frame").replaceChildren(iframe);
  player.querySelector(".player-title").textContent = btn ? btn.textContent : "";
  buttons.forEach((x) => x.classList.toggle("active", x === btn));
  player.hidden = false;
  player.scrollIntoView({ behavior: "smooth", block: "center" });
}

document.querySelectorAll("[data-player-scope]").forEach((scope) =>
  scope.querySelectorAll(".videos button").forEach((b) => {
    b.style.setProperty("--thumb", `url(https://i.ytimg.com/vi/${b.dataset.video}/hqdefault.jpg)`);
    b.addEventListener("click", () => play(scope, b.dataset.video));
  })
);

// "Watch excerpt" links in Works play in the homepage Watch section.
document.querySelectorAll(".play-link").forEach((a) =>
  a.addEventListener("click", (e) => { e.preventDefault(); play(document.getElementById("watch"), a.dataset.video); })
);

// About tabs: one panel whose content swaps, easing its height to the new text.
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const bioTabs = [...document.querySelectorAll(".bio-tablist [role=tab]")];
const bioStage = document.querySelector(".bio-stage");
const showBio = (tab) => {
  if (tab.getAttribute("aria-selected") === "true") return;
  const from = bioStage.offsetHeight;
  bioTabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute("aria-selected", on);
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
  });
  if (reduceMotion.matches || !bioStage.animate) return;
  const to = bioStage.offsetHeight;
  bioStage.animate({ height: [`${from}px`, `${to}px`] }, { duration: 300, easing: "ease" });
  document.getElementById(tab.getAttribute("aria-controls")).animate(
    { opacity: [0, 1], transform: ["translateY(6px)", "none"] }, { duration: 300, easing: "ease" });
};
bioTabs.forEach((tab, i) => {
  tab.addEventListener("click", () => showBio(tab));
  tab.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = bioTabs[(i + step + bioTabs.length) % bioTabs.length];
    next.focus();
    showBio(next);
  });
});

// Gallery lightbox.
const box = document.getElementById("lightbox");
const boxImg = box.querySelector("img");
const sliderMode = window.matchMedia("(max-width: 700px)");
document.querySelectorAll(".gallery a").forEach((a) =>
  a.addEventListener("click", (e) => {
    e.preventDefault();
    if (sliderMode.matches) return; // phones swipe the slider instead
    boxImg.src = a.href;
    boxImg.alt = a.querySelector("img").alt;
    box.hidden = false;
  })
);
// Single photos linked from text (e.g. an award) — open on phones too.
document.querySelectorAll("a[data-lightbox]").forEach((a) =>
  a.addEventListener("click", (e) => {
    e.preventDefault();
    boxImg.src = a.href;
    boxImg.alt = a.dataset.alt || "";
    box.hidden = false;
  })
);
const close = () => { box.hidden = true; boxImg.src = ""; };
box.addEventListener("click", close);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

// Contact form — posts to /api/contact (proxied by nginx to the app backend),
// so her email address never appears on the page.
const form = document.getElementById("contact-form");
form?.addEventListener("submit", async (e) => {
  const formStatus = form.querySelector(".form-status");
  e.preventDefault();
  const btn = form.querySelector("button");
  btn.disabled = true;
  formStatus.textContent = "Sending…";
  try {
    const res = await fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    if (res.ok) {
      form.reset();
      formStatus.textContent = "Thank you — your message has been sent.";
    } else {
      const data = await res.json().catch(() => ({}));
      formStatus.textContent = typeof data.detail === "string" ? data.detail : "Please check your details and try again.";
    }
  } catch {
    formStatus.textContent = "Couldn't send right now — please try again.";
  }
  btn.disabled = false;
});

// Phone sliders (photo galleries and video rows): a "3 / 9" counter in the
// .gallery-count right after each, following the item nearest the centre.
document.querySelectorAll(".gallery, .videos").forEach((row) => {
  const count = row.nextElementSibling;
  if (!count || !count.classList.contains("gallery-count")) return;
  const slides = [...row.children];
  const updateCount = () => {
    // Before any swipe (photos may not have loaded or have widths yet) it's simply the first.
    if (row.scrollLeft < 8) { count.textContent = `1 / ${slides.length}  ·  swipe`; return; }
    const mid = row.scrollLeft + row.clientWidth / 2;
    let i = 0, best = Infinity;
    slides.forEach((s, k) => {
      const d = Math.abs(s.offsetLeft + s.offsetWidth / 2 - mid);
      if (d < best) { best = d; i = k; }
    });
    count.textContent = `${i + 1} / ${slides.length}  ·  swipe`;
  };
  row.addEventListener("scroll", updateCount, { passive: true });
  updateCount();
});

// Upcoming: performances and workshops from the app, via /api/schedule
// (nginx -> backend). Tour stops are grouped under their tour's name; each
// stop links to Google Maps. Built with textContent only — the data is hers,
// but it still never gets interpreted as HTML.
const fmtDay = (iso) => new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const link = (cls, text, href) => { const a = el("a", cls, text); a.href = href; a.target = "_blank"; a.rel = "noopener"; return a; };

function upcomingRow(it, inTour) {
  const li = document.createElement("li");
  li.append(el("span", "when", it.end_date ? `${fmtDay(it.date)} – ${fmtDay(it.end_date)}` : fmtDay(it.date)));
  const body = el("div");
  let what, where;
  if (it.type === "workshop") {
    what = `Workshop · ${it.title}`;
    where = it.time;
  } else if (inTour) {
    what = it.venue || it.city || "Venue to be announced";
    where = [it.venue ? it.city : null, it.time].filter(Boolean).join(" · ");
  } else {
    // One-off performance: its own title, then where and when.
    what = it.title;
    where = [it.venue, it.city, it.time].filter(Boolean).join(" · ");
  }
  const text = el("div");
  text.append(el("div", "what", what));
  if (where) text.append(el("div", "where", where));
  if (it.image) {
    const img = el("img", "poster"); img.src = it.image; img.alt = `${it.title} poster`; img.loading = "lazy";
    body.className = "with-poster"; body.append(img, text);
  } else if (it.posters && it.posters.length) {
    // One-off performance posters: thumbnails, each opening the full-size image.
    const wrap = el("div", "posters");
    for (const p of it.posters) {
      const a = link("", "", p.src);
      const img = el("img", "poster"); img.src = p.src_sm; img.alt = `${it.title} poster`; img.loading = "lazy";
      a.append(img); wrap.append(a);
    }
    body.className = it.posters.length > 1 ? "with-poster many" : "with-poster"; body.append(wrap, text);
  } else body.append(text);
  li.append(body);
  const actions = el("div", "actions");
  if (it.link) actions.append(link("register", "Details & register", it.link));
  if (it.booking_url) actions.append(link("register", "Book tickets", it.booking_url));
  if (!it.link && it.map_url) actions.append(link("register", "Map", it.map_url));
  if (it.instagram) {
    const ig = link("register", "Instagram", it.instagram);
    ig.setAttribute("aria-expanded", "false");
    ig.addEventListener("click", (e) => {
      e.preventDefault();
      const open = li.querySelector(".insta-panel");
      if (open) { open.remove(); ig.setAttribute("aria-expanded", "false"); return; }
      const panel = el("div", "insta-panel insta-card");
      panel.dataset.insta = it.instagram;
      li.append(panel);
      ig.setAttribute("aria-expanded", "true");
      instaEmbed(panel);
    });
    actions.append(ig);
  }
  li.append(actions);
  return li;
}

if (document.querySelector(".upcoming")) fetch("/api/schedule")
  .then((r) => (r.ok ? r.json() : []))
  .then((items) => {
    if (!items.length) return;
    const list = document.querySelector(".upcoming");
    const tours = new Map(); // tour_id -> its group's stop list, in date order
    for (const it of items) {
      if (!it.tour_id) { list.append(upcomingRow(it, false)); continue; }
      if (!tours.has(it.tour_id)) {
        const stops = items.filter((x) => x.tour_id === it.tour_id);
        const group = el("li", "tour-group");
        const head = el("div", "tour-head");
        head.append(el("h3", "", it.title));
        const last = stops[stops.length - 1].date;
        head.append(el("span", "tour-dates", last !== it.date ? `${fmtDay(it.date)} – ${fmtDay(last)}` : fmtDay(it.date)));
        if (it.tour_link) head.append(link("register", "Full schedule & map", it.tour_link));
        const ol = el("ol", "tour-stops");
        group.append(head, ol);
        list.append(group);
        tours.set(it.tour_id, ol);
      }
      tours.get(it.tour_id).append(upcomingRow(it, true));
    }
    document.getElementById("upcoming").hidden = false;
    document.getElementById("nav-upcoming").hidden = false;
  })
  .catch(() => {});

// "Over forty years": 40 in 2026, one more each year after, spelled out.
const yearsInForm = 40 + (new Date().getFullYear() - 2026);
const ONES = ["", "-one", "-two", "-three", "-four", "-five", "-six", "-seven", "-eight", "-nine"];
const TENS = { 4: "forty", 5: "fifty", 6: "sixty", 7: "seventy" };
const yearsWord = TENS[Math.floor(yearsInForm / 10)] ? TENS[Math.floor(yearsInForm / 10)] + ONES[yearsInForm % 10] : String(yearsInForm);
document.querySelectorAll("[data-years]").forEach((el) => { el.textContent = yearsWord; });

// Instagram: official embeds, loaded only on demand — Past events cards when
// they scroll near, Upcoming posts when tapped — so nothing from Meta loads
// for visitors who never get there. Until then (or if Instagram is blocked)
// each one is a plain link.
let instaScript = null;
function instaEmbed(card) {
  const q = document.createElement("blockquote");
  q.className = "instagram-media";
  q.dataset.instgrmPermalink = card.dataset.insta;
  q.dataset.instgrmVersion = "14";
  q.setAttribute("data-instgrm-captioned", "");
  const a = document.createElement("a");
  a.href = card.dataset.insta; a.target = "_blank"; a.rel = "noopener"; a.textContent = "View on Instagram";
  q.append(a);
  card.replaceChildren(q);
  instaScript = instaScript || new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://www.instagram.com/embed.js"; s.async = true; s.onload = resolve;
    document.body.append(s);
  });
  instaScript.then(() => window.instgrm && window.instgrm.Embeds.process());
}

// Past events with photos/videos: Instagram posts are links that open the
// embed inline under them on tap (and close it on a second tap).
document.querySelectorAll(".insta-link[data-insta]").forEach((a) => {
  a.setAttribute("aria-expanded", "false");
  a.addEventListener("click", (e) => {
    e.preventDefault();
    const links = a.parentElement;
    const open = links.nextElementSibling && links.nextElementSibling.classList.contains("insta-panel") ? links.nextElementSibling : null;
    const wasThis = open && open.dataset.insta === a.dataset.insta;
    if (open) open.remove();
    links.querySelectorAll(".insta-link").forEach((x) => x.setAttribute("aria-expanded", "false"));
    if (wasThis) return;
    const panel = el("div", "insta-panel insta-card");
    panel.dataset.insta = a.dataset.insta;
    links.after(panel);
    a.setAttribute("aria-expanded", "true");
    instaEmbed(panel);
  });
});

const instaCards = document.querySelectorAll(".insta-card[data-insta]");
if (instaCards.length) {
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (e.isIntersecting) { io.unobserve(e.target); instaEmbed(e.target); }
  }), { rootMargin: "400px 0px" });
  instaCards.forEach((c) => io.observe(c));
}

// Press page: "Press (n)" links from Works arrive as press?work=<id>; the
// chips at the top filter to one production's articles without a reload.
const pressFilter = document.querySelector(".press-filter");
if (pressFilter) {
  const showWork = (id) => {
    document.querySelectorAll(".press-item").forEach((it) => { it.hidden = !!id && !it.dataset.works.split(" ").includes(id); });
    document.querySelectorAll(".press-year").forEach((y) => { y.hidden = !y.querySelector(".press-item:not([hidden])"); });
    pressFilter.querySelectorAll("a").forEach((a) => a.setAttribute("aria-current", String(a.dataset.work === (id || ""))));
  };
  pressFilter.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    history.replaceState(null, "", a.href);
    showWork(a.dataset.work);
  }));
  showWork(new URLSearchParams(location.search).get("work") || "");
}
