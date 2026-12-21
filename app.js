/* La Veille — affichage des news.
   Les données viennent de news.json, launches.json, status.json
   (générés par fetch_feeds.py) et selections.json (rempli à la main). */
(() => {
  "use strict";

  const PAGE = 40;
  const EXTRA_VIEWS = [
    { id: "selections", label: "Mes sélections" },
    { id: "alire", label: "À lire" },
  ];
  const STATUS_LABELS = {
    Go: ["Confirmé", "go"], TBC: ["À confirmer", "wait"], TBD: ["Date à confirmer", "wait"],
    Hold: ["Suspendu", "bad"], "In Flight": ["En vol", "done"], Success: ["Réussi", "done"],
    Failure: ["Échec", "bad"], "Partial Failure": ["Échec partiel", "bad"],
  };

  /* ---------- Stockage local (facultatif : le site marche sans) ---------- */
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* stockage indisponible */ } },
  };

  const state = {
    cats: [], items: [], launches: [], selections: [], sources: [], generatedAt: null,
    topics: [], regions: [], indices: [], open: {}, summaries: null, finance: null, finHisto: null, finTopic: 0, finChart: null,
    q: "", lang: store.get("veille.lang", "all"), shown: PAGE,
    saved: store.get("veille.saved", []),
    lastVisit: store.get("veille.lastVisit", null),
    loaded: false, error: null,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const viewEl = $("#view");

  /* ---------- Utilitaires ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
  const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const toDate = (iso) => (iso ? new Date(iso) : null);

  const fmtLongDate = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const fmtDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const fmtTime = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const fmtShort = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });
  const fmtLaunch = new Intl.DateTimeFormat("fr-FR", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const fmtMonth = new Intl.DateTimeFormat("fr-FR", { month: "short" });
  const fmtWeekdayShort = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  const rtf = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });

  // Passé : « il y a 25 minutes », « il y a 3 heures », « hier, 18:40 », « mer. 14 oct. »
  // Futur (lancements) : « dans 5 heures », « dans 3 jours »
  function relative(date) {
    if (!date) return "";
    const sec = Math.round((date - Date.now()) / 1000);
    const abs = Math.abs(sec);
    if (sec > 0) {
      if (abs < 3600) return rtf.format(Math.max(1, Math.round(sec / 60)), "minute");
      if (abs < 86400) return rtf.format(Math.round(sec / 3600), "hour");
      return rtf.format(Math.round(sec / 86400), "day");
    }
    if (abs < 60) return "à l’instant";
    if (abs < 3600) return rtf.format(-Math.round(abs / 60), "minute");
    if (abs < 12 * 3600) return rtf.format(-Math.round(abs / 3600), "hour");
    const label = dayLabel(date);
    if (label === "Aujourd’hui" || label === "Hier") return `${label.toLowerCase()}, ${fmtTime.format(date)}`;
    return fmtWeekdayShort.format(date);
  }
  function dayKey(d) { return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
  function dayLabel(d) {
    const today = new Date();
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
    if (dayKey(d) === dayKey(today)) return "Aujourd’hui";
    if (dayKey(d) === dayKey(yesterday)) return "Hier";
    return fmtDay.format(d);
  }

  const catLabel = (id) => (state.cats.find((c) => c.id === id) || {}).label || id;
  const isNew = (it) => state.lastVisit && it.date && Date.parse(it.date) > state.lastVisit;
  const isSaved = (id) => state.saved.some((s) => s.id === id);
  const findItem = (id) => state.items.find((i) => i.id === id) || state.saved.find((i) => i.id === id) || state.selections.find((i) => i.id === id);

  function matches(it) {
    if (state.lang !== "all" && it.lang !== state.lang) return false;
    if (!state.q) return true;
    const hay = fold(`${it.title} ${it.summary || ""} ${it.source} ${it.note || ""}`);
    return fold(state.q).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
  }
  const filtered = (cat, { withTopics = false } = {}) =>
    state.items.filter((it) => (!cat || it.cat === cat) && (withTopics || !it.topic) && matches(it));

  function currentView() {
    const id = location.hash.replace(/^#/, "");
    if (id === "une" || state.cats.some((c) => c.id === id) || EXTRA_VIEWS.some((v) => v.id === id)) return id;
    if (!state.loaded && ["finance", "science", "spatial", "hotellerie"].includes(id)) return id;
    return "une";
  }

  /* ---------- Fragments ---------- */
  const ICON_SAVE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h12v17l-6-4-6 4z"/></svg>';

  function saveButton(it) {
    const on = isSaved(it.id);
    return `<button type="button" class="save" data-save="${esc(it.id)}" aria-pressed="${on}"
      aria-label="${on ? "Retirer de « À lire »" : "Garder pour plus tard"} : ${esc(it.title)}"
      title="${on ? "Retirer de « À lire »" : "Garder pour plus tard"}">${ICON_SAVE}</button>`;
  }

  function meta(it, { showCat = false, timeOnly = false } = {}) {
    const d = toDate(it.date);
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(it.date || "");
    const when = d && dateOnly ? `<time datetime="${esc(it.date)}">${esc(fmtShort.format(d))}</time>`
      : d ? `<time datetime="${esc(it.date)}" title="${esc(fmtLongDate.format(d))} à ${fmtTime.format(d)}">${timeOnly ? fmtTime.format(d) : relative(d)}</time>` : "";
    return `<p class="meta">
      ${showCat ? `<span class="tag">${esc(catLabel(it.cat))}</span>` : ""}
      <span class="src">${esc(it.source)}</span>
      ${when}
      ${it.lang && it.lang !== "fr" ? `<span class="lang" title="Article en anglais">${esc(it.lang.toUpperCase())}</span>` : ""}
      ${isNew(it) ? '<span class="is-new">Nouveau</span>' : ""}
    </p>`;
  }

  function story(it, opts = {}) {
    const img = it.image && !opts.noImage
      ? `<img class="thumb" src="${esc(safeUrl(it.image))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : "";
    return `<article class="story" data-cat="${esc(it.cat)}">
      <div class="story-body">
        ${meta(it, opts)}
        <h3><a href="${esc(safeUrl(it.link))}" target="_blank" rel="noopener">${esc(it.title)}</a></h3>
        ${it.summary && !opts.noSummary ? `<p class="summary">${esc(it.summary)}</p>` : ""}
      </div>
      <div class="story-side">${img}${saveButton(it)}</div>
    </article>`;
  }

  function lead(it) {
    const media = it.image
      ? `<div class="media"><img src="${esc(safeUrl(it.image))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></div>` : "";
    return `<article class="lead${it.image ? "" : " no-media"}" data-cat="${esc(it.cat)}">
      ${media}
      ${meta(it)}
      <h3><a href="${esc(safeUrl(it.link))}" target="_blank" rel="noopener">${esc(it.title)}</a></h3>
      ${it.summary ? `<p class="summary">${esc(it.summary)}</p>` : ""}
      ${saveButton(it)}
    </article>`;
  }

  function list(items, opts) {
    return `<ul class="list${opts && opts.compact ? " compact" : ""}">${items.map((it) => `<li>${story(it, opts)}</li>`).join("")}</ul>`;
  }

  function byDay(items, opts = {}) {
    const groups = [];
    for (const it of items) {
      const d = toDate(it.date) || new Date(0);
      const key = dayKey(d);
      let g = groups[groups.length - 1];
      if (!g || g.key !== key) { g = { key, label: it.date ? dayLabel(d) : "Sans date", items: [] }; groups.push(g); }
      g.items.push(it);
    }
    return groups.map((g) => `<section class="day" aria-label="${esc(g.label)}">
      <h3 class="day-title">${esc(g.label)}</h3>${list(g.items, { ...opts, timeOnly: true })}</section>`).join("");
  }

  function upcomingLaunches(n) {
    const limit = Date.now() - 2 * 3600 * 1000;
    return state.launches.filter((l) => l.net && Date.parse(l.net) > limit).slice(0, n);
  }

  function launchesBlock(n) {
    const items = upcomingLaunches(n);
    if (!items.length) return '<p class="small-empty">Aucun lancement à venir pour l’instant.</p>';
    return `<ul class="launches">${items.map((l) => {
      const d = new Date(l.net);
      const [rocket, mission] = String(l.name || "").split(" | ");
      const [label, kind] = STATUS_LABELS[l.status] || [l.status_label || l.status || "", "wait"];
      const place = String(l.location || "").split(",")[0];
      return `<li class="launch">
        <div class="launch-date" aria-hidden="true"><b>${d.getDate()}</b><span>${esc(fmtMonth.format(d))}</span></div>
        <div>
          <p class="launch-name">${esc(mission || rocket)}</p>
          <p class="launch-sub"><time datetime="${esc(l.net)}">${esc(fmtLaunch.format(d))} · ${esc(relative(d))}</time></p>
          <p class="launch-sub">${esc([mission ? rocket : null, l.provider, place].filter(Boolean).join(" · "))}</p>
          ${label ? `<span class="chip ${kind}">${esc(label)}</span>` : ""}
        </div>
      </li>`;
    }).join("")}</ul>`;
  }

  function pick(s) {
    return `<article class="pick" data-cat="${esc(s.cat || "selections")}">
      ${meta(s, { showCat: !!s.cat })}
      <h3><a href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">${esc(s.title)}</a></h3>
      ${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}
    </article>`;
  }

  /* ---------- Vues ---------- */
  function viewFront() {
    if (state.q) return viewResults();
    const sections = state.cats.map((cat) => {
      const items = filtered(cat.id);
      let body = summaryBody(cat.id);
      if (body) {
        // le résumé du jour remplace les articles sur la page d'accueil
      } else if (!items.length) {
        body = '<p class="small-empty">Rien de neuf dans cette rubrique pour le moment.</p>';
      } else {
        const top = items[0]; // toujours le plus récent en tête, avec ou sans image
        const rest = items.filter((i) => i !== top).slice(0, 4);
        body = `<div class="cat-block">${lead(top)}${list(rest, { compact: true, noSummary: true, noImage: true })}</div>`;
      }
      return `<section data-cat="${esc(cat.id)}" aria-labelledby="h-${esc(cat.id)}">
        <div class="section-head"><h2 id="h-${esc(cat.id)}"><a href="#${esc(cat.id)}">${esc(cat.label)}</a></h2>
        <a class="more" href="#${esc(cat.id)}">Toute la rubrique →</a></div>${body}</section>`;
    }).join("");

    const picks = [...state.selections].sort(byDateDesc).slice(0, 3);
    const rail = `<aside class="rail" aria-label="En bref">
      <section class="panel" data-cat="spatial"><h2>Prochains lancements <a href="#spatial">Spatial →</a></h2>${launchesBlock(4)}</section>
      <section class="panel" data-cat="selections"><h2>Mes sélections <a href="#selections">Tout voir →</a></h2>
        ${picks.length ? picks.map(pick).join("") : '<p class="small-empty">Tes articles commentés apparaîtront ici.</p>'}</section>
    </aside>`;
    return `<div class="front"><div class="sections">${summaryIntro()}${sections}</div>${rail}</div>`;
  }

  function viewResults() {
    const items = filtered(null, { withTopics: true });
    if (!items.length) return emptySearch();
    return `<div class="feed-col"><h2 class="page-title">Résultats</h2>
      <p class="page-intro">${items.length} article${items.length > 1 ? "s" : ""} pour « ${esc(state.q)} ».</p>
      ${paged(items, { showCat: true })}</div>`;
  }

  function viewCategory(id, { plain = false } = {}) {
    const cat = state.cats.find((c) => c.id === id);
    const items = filtered(id, { withTopics: !!state.q });
    const topicBlocks = state.q || plain ? "" : state.topics.filter((t) => t.cat === id).map(topicBlock).join("");
    const names = [...new Set(state.sources.filter((s) => s.cat === id && !s.topic).map((s) => s.name))];
    const hasTopic = state.sources.some((s) => s.cat === id && s.topic);
    const intro = names.length ? `Sources : ${names.map(esc).join(", ")}${hasTopic ? ", et des recherches Google News par région" : ""}.` : "";
    const launch = id === "spatial" && !state.q
      ? `<section class="panel launch-strip" data-cat="spatial"><h2>Prochains lancements</h2>${launchesBlock(6)}</section>` : "";
    const body = items.length ? paged(items) : (state.q || state.lang !== "all" ? emptySearch() : `<div class="empty"><h2>Rien pour l’instant</h2><p>Aucun article récent dans cette rubrique. Les flux sont relus chaque matin.</p></div>`);
    return `<div class="feed-col" data-cat="${esc(id)}"><h2 class="page-title">${esc(cat.label)}</h2>
      <p class="page-intro">${intro}</p>${topicBlocks}${launch}
      ${topicBlocks ? `<h2 class="stream-title">Toute l’actualité ${esc(cat.label.toLowerCase())}</h2>` : ""}${body}</div>`;
  }

  /* ---------- Résumé du jour (écrit chaque matin par Claude, data/summaries.json) ---------- */
  const fmtDigestDate = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  function currentSummary(catId) {
    const all = state.summaries;
    const sum = all && all.rubriques && all.rubriques[catId];
    return sum && Array.isArray(sum.points) && sum.points.length ? sum : null;
  }

  // Ligne en tête de la page d'accueil : date du résumé + mention
  function summaryIntro() {
    const all = state.summaries;
    if (!all || !state.cats.some((c) => currentSummary(c.id))) return "";
    const d = all.generated_at ? new Date(all.generated_at) : null;
    const old = d && Date.now() - d > 36 * 3600 * 1000;
    const when = !d ? "L’essentiel du jour"
      : old ? `L’essentiel du ${fmtDigestDate.format(d)}`
      : `L’essentiel de ce ${d.getHours() < 12 ? "matin" : "jour"}`;
    return `<p class="digest-intro"><strong>${esc(when)}</strong>${d ? ` · <time datetime="${esc(all.generated_at)}">${esc(fmtTime.format(d))}</time>` : ""}
      — résumé rédigé par Claude à partir des titres et extraits des articles. Les détails sont dans les liens et dans chaque rubrique.</p>`;
  }

  // Corps d'une section de la page d'accueil : accroche + points avec leurs sources
  function summaryBody(catId) {
    const sum = currentSummary(catId);
    if (!sum) return "";
    return `<div class="digest">
      ${sum.titre ? `<p class="digest-lede">${esc(sum.titre)}</p>` : ""}
      <ul class="digest-points">${sum.points.map((pt) => `<li>
        <p>${esc(pt.texte)}</p>
        ${Array.isArray(pt.articles) && pt.articles.length ? `<p class="digest-refs">${pt.articles.filter((r) => r && r.url).map((r) =>
          `<a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener" title="${esc(r.titre || "")}">${esc(r.source || hostOf(r.url))}</a>`).join("")}</p>` : ""}
      </li>`).join("")}</ul>
    </div>`;
  }

  /* ---------- Finance : tableau de bord, mouvements, carte des sujets ----------
     finance.json (chiffres à la dernière clôture) est écrit chaque matin par fetch_finance.py ;
     finance-histo.json (historique des graphiques) n'est chargé qu'au premier clic sur un chiffre ;
     les sujets du jour et l'explication des mouvements viennent du résumé du matin (summaries.json). */
  const FR = "fr-CH";
  const nf = (dec) => new Intl.NumberFormat(FR, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const fmtMonthLong = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
  const fmtMonthShort = new Intl.DateTimeFormat("fr-FR", { month: "short" });
  const fmtStamp = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const fmtAxis = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "2-digit" });
  const finItems = () => (state.finance ? state.finance.groupes.flatMap((g) => g.items) : []);
  const finFind = (id) => finItems().find((i) => i.id === id) || ((state.finance && state.finance.mouvements) || []).find((m) => m.id === id);

  function finValue(it, v = it.valeur) {
    if (v == null) return "–";
    const dec = it.dec ?? (Math.abs(v) >= 1000 ? 0 : 2);
    if (it.bas != null && v === it.valeur) return `${nf(2).format(it.bas)}–${nf(2).format(v)} %`;
    const n = nf(dec).format(v);
    return it.unite === "%" ? `${n} %` : it.unite === "pb" ? `${n} pb` : it.unite === "$" ? `${n} $` : it.unite === "€" ? `${n} €` : n;
  }
  function finVar(v, type) {
    if (v == null) return "";
    const cls = v > 0 ? "up" : v < 0 ? "down" : "flat";
    const sign = v > 0 ? "+" : v < 0 ? "−" : "";
    const a = Math.abs(v);
    const txt = v === 0 ? "stable"
      : type === "pct" ? `${sign}${nf(2).format(a)} %`
      : type === "pb" ? `${sign}${nf(a < 10 && a % 1 ? 1 : 0).format(a)} pb`
      : `${sign}${nf(1).format(a)} pt`;
    return `<span class="fin-var ${cls}">${txt}</span>`;
  }
  function finWhen(it) {
    if (!it.date) return "";
    const d = new Date(`${it.date}T12:00:00`);
    return it.freq === "mensuel" ? fmtMonthShort.format(d).replace(".", "") : fmtDayShort.format(d);
  }
  function spark(values, w = 72, h = 22) {
    const v = (values || []).filter((x) => x != null);
    if (v.length < 2) return "";
    const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
    const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 2 - (x - lo) / span * (h - 4)).toFixed(1)}`).join(" ");
    const trend = v[v.length - 1] > v[0] ? "up" : v[v.length - 1] < v[0] ? "down" : "flat";
    return `<svg class="spark ${trend}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts}"/></svg>`;
  }
  const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3h8v8M13 3 4 12"/></svg>';

  function finRow(it) {
    const label = `${it.nom}${it.detail ? `, ${it.detail}` : ""}`;
    return `<li class="fin-row${it.stale ? " stale" : ""}">
      <button type="button" class="fin-open" data-fin="${esc(it.id)}" aria-label="${esc(label)} : ${esc(finValue(it))}. Voir le graphique">
        <span class="fin-name">${esc(it.nom)}${it.detail ? `<small>${esc(it.detail)}</small>` : ""}</span>
        <span class="fin-val">${esc(finValue(it))}</span>
        <span class="fin-chg">${finVar(it.var, it.var_type)}<time datetime="${esc(it.date)}">${esc(finWhen(it))}${it.freq === "mensuel" ? " · mensuel" : ""}</time></span>
        ${spark(it.spark)}
      </button>
      ${it.direct ? `<a class="fin-live" href="${esc(safeUrl(it.direct))}" target="_blank" rel="noopener" title="Suivre ${esc(it.nom)} en direct" aria-label="Suivre ${esc(it.nom)} en direct (nouvel onglet)">${ARROW}</a>` : ""}
    </li>`;
  }

  function finBoard() {
    return `<div class="fin-board">${state.finance.groupes.filter((g) => g.items.length).map((g) => `
      <section class="fin-group" aria-labelledby="fg-${esc(g.id)}"><h3 id="fg-${esc(g.id)}">${esc(g.nom)}</h3>
        <ul>${g.items.map(finRow).join("")}</ul></section>`).join("")}</div>`;
  }

  function finMoves() {
    const moves = (state.finance && state.finance.mouvements) || [];
    const sum = currentSummary("finance") || (state.summaries && state.summaries.rubriques && state.summaries.rubriques.finance) || {};
    const why = sum.mouvements || {};
    const body = moves.length ? `<ol class="fin-moves">${moves.map((m) => {
      const w = why[m.id];
      const refs = w && Array.isArray(w.articles) ? w.articles.filter((r) => r && r.url) : [];
      return `<li class="fin-move">
        <button type="button" class="fin-open" data-fin="${esc(m.id)}" aria-label="${esc(m.nom)}, voir le graphique">
          <span class="fm-fam">${esc(m.famille)}</span>
          <span class="fm-name">${esc(m.nom)}</span>
          <span class="fm-move">${finVar(m.move, m.move_type)}<small>${m.horizon === "1 séance" ? "sur la dernière séance" : "sur 5 séances"}</small></span>
          ${spark(m.spark, 120, 34)}
          <span class="fm-ratio">${esc(nf(1).format(m.ratio))} fois sa variation habituelle</span>
        </button>
        ${w && w.texte ? `<p class="fm-why">${esc(w.texte)}</p>` : ""}
        ${refs.length ? `<p class="digest-refs">${refs.map((r) => `<a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener" title="${esc(r.titre || "")}">${esc(r.source || hostOf(r.url))}</a>`).join("")}</p>` : ""}
      </li>`;
    }).join("")}</ol>` : `<p class="small-empty">Rien d’inhabituel sur la dernière séance : tous les marchés suivis ont bougé dans leurs proportions normales.</p>`;
    return `<section class="fin-section" aria-labelledby="fin-moves-t"><div class="fin-head"><h2 id="fin-moves-t">Ce qui a bougé</h2>
      <p>Les mouvements les plus inhabituels parmi une soixantaine de marchés, mesurés par rapport à leur variation habituelle des trois derniers mois.</p></div>${body}</section>`;
  }

  /* Carte des sujets : un rectangle par sujet, d'autant plus grand que le sujet compte d'articles (treemap « squarified ») */
  function squarify(weights, x, y, w, h) {
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    const items = weights.map((v, i) => ({ i, a: (v / total) * w * h })).sort((p, q) => q.a - p.a);
    const out = [];
    let rest = items, rx = x, ry = y, rw = w, rh = h;
    const worst = (row, side) => { const s = row.reduce((a, r) => a + r.a, 0); return Math.max(...row.map((r) => Math.max((side * side * r.a) / (s * s), (s * s) / (side * side * r.a)))); };
    while (rest.length) {
      const side = Math.min(rw, rh);
      let row = [rest[0]], k = 1;
      while (k < rest.length && worst([...row, rest[k]], side) <= worst(row, side)) { row.push(rest[k]); k++; }
      const s = row.reduce((a, r) => a + r.a, 0);
      if (rw >= rh) { const cw = s / rh; let cy = ry; row.forEach((r) => { const ch = r.a / cw; out[r.i] = [rx, cy, cw, ch]; cy += ch; }); rx += cw; rw -= cw; }
      else { const ch = s / rw; let cx = rx; row.forEach((r) => { const cw2 = r.a / ch; out[r.i] = [cx, ry, cw2, ch]; cx += cw2; }); ry += ch; rh -= ch; }
      rest = rest.slice(k);
    }
    return out;
  }

  function finTopics() {
    const sum = (state.summaries && state.summaries.rubriques && state.summaries.rubriques.finance) || {};
    const topics = (Array.isArray(sum.sujets) ? sum.sujets : []).filter((t) => t && t.titre);
    const all = filtered("finance", { withTopics: true });
    const allList = `<div class="fin-all">${state.open["fin:all"] ? paged(all) : ""}
      <button type="button" class="btn secondary" data-open="fin:all" aria-expanded="${!!state.open["fin:all"]}">${state.open["fin:all"] ? "Masquer la liste complète" : `Voir tous les articles finance par date (${all.length})`}</button></div>`;
    if (!topics.length) {
      return `<section class="fin-section" aria-labelledby="fin-topics-t"><div class="fin-head"><h2 id="fin-topics-t">Les articles</h2>
        <p>La carte des sujets du jour arrive avec le résumé du matin ; en attendant, voici l’actualité par date.</p></div>${paged(all)}</section>`;
    }
    const sel = Math.min(state.finTopic || 0, topics.length - 1);
    const weights = topics.map((t) => Math.max(1, (t.articles || []).length));
    const rects = squarify(weights, 0, 0, 100, 100);
    const t = topics[sel];
    const tiles = topics.map((tp, i) => {
      const [x, y, w, h] = rects[i];
      const n = (tp.articles || []).length;
      return `<button type="button" class="fin-tile${i === sel ? " on" : ""}${w * h < 900 ? " small" : ""}" data-topic="${i}" aria-pressed="${i === sel}"
        style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;width:${w.toFixed(2)}%;height:${h.toFixed(2)}%;--w:${(weights[i] / Math.max(...weights)).toFixed(2)}">
        <span class="ft-title">${esc(tp.titre)}</span>${tp.resume ? `<span class="ft-sum">${esc(tp.resume)}</span>` : ""}
        <span class="ft-n">${n} article${n > 1 ? "s" : ""}</span></button>`;
    }).join("");
    const arts = (t.articles || []).filter((a) => a && a.url).map((a) => {
      const it = state.items.find((x) => x.link === a.url);
      return `<li><a href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener">${esc(a.titre || (it && it.title) || a.url)}</a>
        <span class="deal-meta">${esc(a.source || (it && it.source) || hostOf(a.url))}${it && it.date ? ` · <time datetime="${esc(it.date)}">${esc(relative(new Date(it.date)))}</time>` : ""}</span></li>`;
    }).join("");
    return `<section class="fin-section" aria-labelledby="fin-topics-t"><div class="fin-head"><h2 id="fin-topics-t">Les sujets du jour</h2>
      <p>Les articles de la veille regroupés par sujet ; plus un rectangle est grand, plus le sujet a fait parler. Touche un sujet pour ses articles.</p></div>
      <div class="fin-map" role="group" aria-label="Carte des sujets">${tiles}</div>
      <div class="fin-topic" aria-live="polite"><h3>${esc(t.titre)}</h3>${t.texte ? `<p>${esc(t.texte)}</p>` : ""}<ul class="deal-list">${arts}</ul></div>
      ${allList}</section>`;
  }

  function viewFinance() {
    if (!state.finance) return viewCategory("finance", { plain: true });
    const d = state.finance.generated_at ? new Date(state.finance.generated_at) : null;
    return `<div class="feed-col fin" data-cat="finance"><h2 class="page-title">Finance</h2>
      <p class="page-intro">Chiffres à la dernière clôture${d ? `, mis à jour le ${esc(fmtStamp.format(d))}` : ""}. Touche un chiffre pour son graphique ; la flèche ouvre le cours en direct.</p>
      ${finBoard()}${finMoves()}${finTopics()}</div>`;
  }

  /* ---------- Graphique (fenêtre) ---------- */
  const RANGES = { quotidien: [["1M", 31], ["3M", 92], ["1A", 366], ["5A", 1830]], mensuel: [["1A", 366], ["2A", 731], ["5A", 1830]] };
  async function finHisto() {
    if (!state.finHisto) state.finHisto = getJSON("finance-histo.json").then((h) => h.series || {}).catch(() => ({}));
    return state.finHisto;
  }
  async function openChart(id) {
    const it = finFind(id);
    if (!it) return;
    const dlg = $("#fin-dlg");
    state.finChart = { id, range: it.freq === "mensuel" ? "2A" : "1A" };
    dlg.innerHTML = chartShell(it, null);
    if (!dlg.open) dlg.showModal();
    const all = await finHisto();
    state.finChart.series = all[id] || [];
    drawChart();
  }
  function chartShell(it, body) {
    const freq = it.freq || "quotidien";
    const r = state.finChart.range;
    const unit = it.var_type || it.move_type;
    return `<div class="dlg-in"><header><div><h2>${esc(it.nom)}</h2>${it.detail || it.famille ? `<p>${esc(it.detail || it.famille)}</p>` : ""}</div>
      <button type="button" class="dlg-x" data-close aria-label="Fermer">×</button></header>
      <p class="dlg-val"><span>${esc(finValue(it))}</span>${finVar(it.var ?? it.move, unit)}<time datetime="${esc(it.date)}">${it.freq === "mensuel" ? esc(fmtMonthLong.format(new Date(`${it.date}T12:00:00`))) : `clôture du ${esc(fmtDayShort.format(new Date(`${it.date}T12:00:00`)))}`}</time></p>
      <div class="dlg-ranges" role="group" aria-label="Période">${RANGES[freq].map(([k]) => `<button type="button" data-range="${k}" aria-pressed="${k === r}">${k}</button>`).join("")}</div>
      <div class="dlg-chart" id="dlg-chart">${body || '<p class="dlg-wait">Chargement de l’historique…</p>'}</div>
      <footer><span>${it.source ? `Source : ${esc(it.source)}` : ""}${it.freq === "mensuel" ? " · donnée mensuelle" : ""}</span>
      ${it.direct ? `<a class="btn" href="${esc(safeUrl(it.direct))}" target="_blank" rel="noopener">Suivre en direct ${ARROW}</a>` : ""}</footer></div>`;
  }
  function drawChart() {
    const c = state.finChart, it = finFind(c.id), box = $("#dlg-chart");
    if (!it || !box) return;
    const days = (RANGES[it.freq || "quotidien"].find(([k]) => k === c.range) || [0, 366])[1];
    const cut = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
    const pts = (c.series || []).filter(([d]) => d >= cut);
    if (pts.length < 2) { box.innerHTML = '<p class="dlg-wait">Pas assez d’historique pour cette période.</p>'; return; }
    const W = 640, H = 260, L = 8, R = 58, T = 12, B = 26;
    const vals = pts.map((p) => p[1]), lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.01 || 1;
    const y0 = lo - pad, y1 = hi + pad;
    const t0 = Date.parse(pts[0][0]), t1 = Date.parse(pts[pts.length - 1][0]);
    const X = (d) => L + ((Date.parse(d) - t0) / (t1 - t0 || 1)) * (W - L - R);
    const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    const line = pts.map(([d, v], i) => `${i ? "L" : "M"}${X(d).toFixed(1)},${Y(v).toFixed(1)}`).join("");
    const trend = vals[vals.length - 1] >= vals[0] ? "up" : "down";
    const ticks = [0, 0.5, 1].map((f) => y0 + pad + f * (hi - lo));
    const fmtTick = (v) => finValue({ ...it, bas: null, dec: Math.abs(hi - lo) < 1 ? Math.max(2, it.dec || 0) : it.dec }, v);
    const chg = it.var_type === "pct" || it.move_type === "pct" ? (vals[vals.length - 1] / vals[0] - 1) * 100
      : (it.unite === "%" ? (vals[vals.length - 1] - vals[0]) * 100 : vals[vals.length - 1] - vals[0]);
    box.innerHTML = `<svg class="chart ${trend}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(it.nom)} du ${esc(fmtAxis.format(new Date(t0)))} au ${esc(fmtAxis.format(new Date(t1)))}, de ${esc(fmtTick(vals[0]))} à ${esc(fmtTick(vals[vals.length - 1]))}">
      <defs><linearGradient id="cg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="g0"/><stop offset="1" class="g1"/></linearGradient></defs>
      ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ylab" x="${W - R + 6}" y="${(Y(v) + 4).toFixed(1)}">${esc(fmtTick(v))}</text>`).join("")}
      <path class="area" d="${line}L${X(pts[pts.length - 1][0]).toFixed(1)},${H - B}L${X(pts[0][0]).toFixed(1)},${H - B}Z"/>
      <path class="line" d="${line}"/>
      <text class="xlab" x="${L}" y="${H - 6}">${esc(fmtAxis.format(new Date(t0)))}</text>
      <text class="xlab" x="${W - R}" y="${H - 6}" text-anchor="end">${esc(fmtAxis.format(new Date(t1)))}</text>
      <g class="cursor" style="display:none"><line y1="${T}" y2="${H - B}"/><circle r="4"/></g>
      <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/></svg>
      <p class="dlg-read" aria-live="polite">Sur la période : ${finVar(Math.round(chg * 100) / 100, it.var_type || it.move_type)} · plus bas ${esc(fmtTick(lo))} · plus haut ${esc(fmtTick(hi))}</p>`;
    const svg = box.querySelector("svg"), cur = svg.querySelector(".cursor"), read = box.querySelector(".dlg-read");
    const base = read.innerHTML;
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * W;
      const t = t0 + ((x - L) / (W - L - R)) * (t1 - t0);
      let best = pts[0];
      for (const p of pts) if (Math.abs(Date.parse(p[0]) - t) < Math.abs(Date.parse(best[0]) - t)) best = p;
      cur.style.display = "";
      cur.querySelector("line").setAttribute("x1", X(best[0])); cur.querySelector("line").setAttribute("x2", X(best[0]));
      cur.querySelector("circle").setAttribute("cx", X(best[0])); cur.querySelector("circle").setAttribute("cy", Y(best[1]));
      read.innerHTML = `<strong>${esc(fmtTick(best[1]))}</strong> le ${esc(fmtAxis.format(new Date(`${best[0]}T12:00:00`)))}`;
    };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", () => { cur.style.display = "none"; read.innerHTML = base; });
  }

  /* ---------- Blocs par région : Transactions (hôtellerie) et Marchés (finance) ---------- */
  const SHOWN_PER_REGION = 4;
  const fmtNum = new Intl.NumberFormat("fr-CH", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const fmtPct = new Intl.NumberFormat("fr-CH", { maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: "exceptZero" });
  const fmtPct1 = new Intl.NumberFormat("fr-CH", { maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: "exceptZero" });
  const fmtDayShort = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });

  function pct(v, label) {
    if (v == null) return "";
    const cls = v > 0 ? "up" : v < 0 ? "down" : "flat";
    const arrow = v > 0 ? "▲" : v < 0 ? "▼" : "■";
    return `<span class="pct ${cls}"${label ? ` title="${esc(label)}"` : ""}><span aria-hidden="true">${arrow}</span> ${esc(fmtPct.format(v))} %</span>`;
  }

  function indexTile(ix) {
    if (ix.last == null) return "";
    const d = ix.date ? new Date(`${ix.date}T12:00:00`) : null;
    return `<div class="idx${ix.stale ? " stale" : ""}">
      <p class="idx-name"><span>${esc(ix.name)}</span>${d ? `<time datetime="${esc(ix.date)}" title="Dernière clôture">${esc(fmtDayShort.format(d))}</time>` : ""}</p>
      <p class="idx-value">${esc(fmtNum.format(ix.last))}</p>
      <p class="idx-change">${pct(ix.change_pct, "Variation sur la dernière séance")}</p>
      <p class="idx-meta">${ix.month_pct != null ? `1 mois ${esc(fmtPct1.format(ix.month_pct))} %` : ""}</p>
    </div>`;
  }

  function regionCard(topic, region, items) {
    const key = `${topic.id}:${region.id}`;
    const isOpen = !!state.open[key];
    const shown = isOpen ? items : items.slice(0, SHOWN_PER_REGION);
    const indices = topic.id === "marches" ? state.indices.filter((ix) => ix.region === region.id && ix.last != null) : [];
    const list = items.length
      ? `<ul class="deal-list">${shown.map((it) => `<li>
          <a href="${esc(safeUrl(it.link))}" target="_blank" rel="noopener">${esc(it.title)}</a>
          <span class="deal-meta">${esc(it.source)}${it.date ? ` · <time datetime="${esc(it.date)}">${esc(relative(new Date(it.date)))}</time>` : ""}${it.lang && it.lang !== "fr" ? ' <span class="lang">EN</span>' : ""}${isNew(it) ? ' <span class="is-new">Nouveau</span>' : ""}</span>
        </li>`).join("")}</ul>`
      : `<p class="small-empty">${topic.id === "marches" ? "Pas d’actualité récente." : "Rien de repéré ces 4 derniers jours."}</p>`;
    const more = items.length > SHOWN_PER_REGION
      ? `<button type="button" class="link-btn" data-open="${esc(key)}" aria-expanded="${isOpen}">${isOpen ? "Réduire" : items.length - SHOWN_PER_REGION === 1 ? "Afficher l’autre" : `Afficher les ${items.length - SHOWN_PER_REGION} autres`}</button>` : "";
    return `<article class="region-card">
      <h3 class="region-name">${esc(region.label)}${items.length ? ` <span class="region-count">${items.length}</span>` : ""}</h3>
      ${indices.length ? `<div class="idx-grid">${indices.map(indexTile).join("")}</div>` : ""}
      ${list}${more}
    </article>`;
  }

  function topicBlock(topic) {
    const items = state.items.filter((it) => it.topic === topic.id && matches(it));
    const regions = state.regions.length ? state.regions : [{ id: "monde", label: "International" }];
    const cards = regions.map((r) => {
      const inRegion = items.filter((it) => (it.region || "monde") === r.id);
      if (r.id === "monde" && !inRegion.length) return "";
      return regionCard(topic, r, inRegion);
    }).join("");
    return `<section class="topic-block" data-topic="${esc(topic.id)}" aria-labelledby="t-${esc(topic.id)}">
      <div class="topic-head"><h2 id="t-${esc(topic.id)}">${esc(topic.label)}</h2>
      <p>${esc(topic.intro || "")}</p></div>
      <div class="region-grid">${cards}</div>
    </section>`;
  }

  function viewSelections() {
    const items = state.selections.filter(matches).sort(byDateDesc);
    if (!state.selections.length) {
      return `<div class="empty"><h2>Pas encore de sélection</h2>
        <p>Ajoute les articles qui t’ont marqué, avec ton commentaire, dans le fichier <code>selections.json</code> de ton dépôt GitHub. Le site se met à jour tout seul en une minute environ.</p>
        <p>Le mode d’emploi est dans le fichier <code>README.md</code>.</p></div>`;
    }
    if (!items.length) return emptySearch();
    return `<div class="feed-col" data-cat="selections"><h2 class="page-title">Mes sélections</h2>
      <p class="page-intro">Les articles que j’ai choisis et commentés.</p>
      <div>${items.map(pick).join("")}</div></div>`;
  }

  function viewSaved() {
    const items = [...state.saved].filter(matches);
    if (!state.saved.length) {
      return `<div class="empty"><h2>Rien de côté</h2>
        <p>Utilise le marque-page à côté d’un article pour le garder ici. La liste est enregistrée dans ce navigateur uniquement.</p>
        <p><a class="btn secondary" href="#une" style="display:inline-flex;align-items:center;text-decoration:none">Retour à la une</a></p></div>`;
    }
    if (!items.length) return emptySearch();
    return `<div class="feed-col" data-cat="alire"><h2 class="page-title">À lire</h2>
      <p class="page-intro">${state.saved.length} article${state.saved.length > 1 ? "s" : ""} gardé${state.saved.length > 1 ? "s" : ""} pour plus tard, enregistrés dans ce navigateur.</p>
      ${list(items, { showCat: true })}</div>`;
  }

  function paged(items, opts = {}) {
    const visible = items.slice(0, state.shown);
    const more = items.length > visible.length
      ? `<div class="load-more"><button type="button" class="btn secondary" data-more>Afficher plus (${items.length - visible.length} restants)</button></div>` : "";
    return byDay(visible, opts) + more;
  }

  function emptySearch() {
    const what = state.q ? `ne correspond à « ${esc(state.q)} »` : "ne correspond à ce filtre";
    return `<div class="empty"><h2>Aucun résultat</h2><p>Aucun article ${what}${state.lang !== "all" ? ` en ${state.lang === "fr" ? "français" : "anglais"}` : ""}.</p>
      <button type="button" class="btn secondary" data-clear>Effacer les filtres</button></div>`;
  }

  function viewError() {
    return `<div class="empty"><h2>Impossible de charger les news</h2>
      <p>Le fichier de données n’a pas pu être lu (${esc(state.error)}). Vérifie ta connexion, puis réessaie.</p>
      <button type="button" class="btn" data-retry>Réessayer</button></div>`;
  }

  const byDateDesc = (a, b) => (b.date || "").localeCompare(a.date || "");

  /* ---------- Rendu ---------- */
  function renderTabs() {
    const view = currentView();
    const tabs = [{ id: "une", label: "À la une" }, ...state.cats, ...EXTRA_VIEWS].map((t) => {
      let count = "";
      if (state.cats.some((c) => c.id === t.id)) {
        const n = state.items.filter((it) => it.cat === t.id && isNew(it)).length;
        if (n) count = `<span class="count" aria-label="${n} nouveaux">${n}</span>`;
      } else if (t.id === "alire" && state.saved.length) {
        count = `<span class="count neutral" aria-label="${state.saved.length} gardés">${state.saved.length}</span>`;
      }
      return `<a class="tab" data-cat="${esc(t.id)}" href="#${esc(t.id)}"${view === t.id ? ' aria-current="page"' : ""}>${esc(t.label)}${count}</a>`;
    });
    $("#tabs").innerHTML = tabs.join("");
    const current = $("#tabs [aria-current]");
    if (current) current.scrollIntoView({ block: "nearest", inline: "nearest" });
    const anyNew = state.items.some(isNew);
    $("#mark-seen").hidden = !anyNew;
  }

  function renderHeader() {
    $("#today").textContent = fmtLongDate.format(new Date());

    if (!state.generatedAt) {
      $("#updated").textContent = state.error ? "Données indisponibles" : state.loaded ? "Première mise à jour en attente" : "Chargement…";
      return;
    }
    const d = new Date(state.generatedAt);
    const ok = state.sources.filter((s) => s.ok).length;
    const late = Date.now() - d > 30 * 3600 * 1000 ? " (en retard)" : "";
    $("#updated").innerHTML = `Mis à jour <time datetime="${esc(state.generatedAt)}" title="${esc(fmtLongDate.format(d))} à ${fmtTime.format(d)}">${esc(relative(d))}</time>${late}`
      + (state.sources.length ? ` · ${ok}/${state.sources.length} sources` : "");
  }

  function renderSources() {
    $("#sources-list").innerHTML = state.sources.map((s) => `<li title="${esc(s.error || "")}">
      <span class="dot${s.ok ? "" : " err"}" aria-hidden="true"></span>
      <span><b>${esc(s.name)}</b> · ${esc(catLabel(s.cat))} · ${s.ok ? `${s.count} lu${s.count > 1 ? "s" : ""} ce matin` : "en panne"}${s.archived != null ? ` · ${s.archived} en archive` : ""}</span></li>`).join("")
      || "<li>Aucune information.</li>";
  }

  function render() {
    renderHeader();
    renderTabs();
    viewEl.setAttribute("aria-busy", String(!state.loaded && !state.error));
    if (state.error) { viewEl.innerHTML = viewError(); return; }
    if (!state.loaded) return;
    const view = currentView();
    const found = [...state.cats, ...EXTRA_VIEWS].find((v) => v.id === view);
    document.title = view === "une" || !found ? "La Veille" : `${found.label} · La Veille`;
    renderRoomHead(view);
    viewEl.innerHTML =
      view === "une" ? viewFront()
      : view === "selections" ? viewSelections()
      : view === "alire" ? viewSaved()
      : view === "finance" && !state.q ? viewFinance()
      : viewCategory(view);
  }

  /* ---------- Données ---------- */
  async function getJSON(path) {
    const res = await fetch(path, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${path} : erreur ${res.status}`);
    return res.json();
  }

  function apply({ news, launches, selections, status, markets, summaries, finance, previewLastVisit }) {
    if (previewLastVisit && !state.lastVisit) state.lastVisit = previewLastVisit;
    state.cats = news.categories || [];
    state.topics = news.topics || [];
    state.regions = news.regions || [];
    state.indices = (markets && markets.indices) || [];
    state.summaries = summaries || null;
    state.finance = finance && Array.isArray(finance.groupes) && finance.groupes.length ? finance : null;
    state.items = news.items || [];
    state.generatedAt = news.generated_at || null;
    state.launches = (launches && launches.launches) || [];
    state.sources = (status && status.sources) || [];
    state.selections = (Array.isArray(selections) ? selections : (selections && selections.items) || [])
      .filter((s) => s && s.title && s.link)
      .map((s, i) => ({ id: `sel-${i}`, source: s.source || hostOf(s.link), lang: s.lang || "fr", ...s }));
    state.loaded = true;
    state.error = null;
  }

  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; } }

  async function load() {
    state.error = null;
    if (window.__VEILLE__) { apply(window.__VEILLE__); render(); renderSources(); return; }
    const [news, launches, selections, status, markets, summaries, finance] = await Promise.allSettled([
      getJSON("news.json"), getJSON("launches.json"), getJSON("selections.json"), getJSON("status.json"),
      getJSON("markets.json"), getJSON("summaries.json"), getJSON("finance.json"),
    ]);
    if (news.status === "rejected") {
      state.error = news.reason && news.reason.message ? news.reason.message : "erreur inconnue";
      render();
      return;
    }
    const val = (r) => (r.status === "fulfilled" ? r.value : null);
    apply({ news: news.value, launches: val(launches), selections: val(selections), status: val(status), markets: val(markets), summaries: val(summaries), finance: val(finance) });
    render();
    frameHero(scene.view);
    renderSources();
  }

  /* ---------- Interactions ---------- */
  function toggleSave(id) {
    const it = findItem(id);
    if (!it) return;
    if (isSaved(id)) state.saved = state.saved.filter((s) => s.id !== id);
    else state.saved = [{ ...it, savedAt: new Date().toISOString() }, ...state.saved];
    store.set("veille.saved", state.saved);
    if (currentView() === "alire") { render(); return; }
    const on = isSaved(id);
    document.querySelectorAll(`[data-save="${CSS.escape(id)}"]`).forEach((btn) => {
      btn.setAttribute("aria-pressed", String(on));
      const label = on ? "Retirer de « À lire »" : "Garder pour plus tard";
      btn.title = label;
      btn.setAttribute("aria-label", `${label} : ${it.title}`);
    });
    renderTabs();
  }

  document.addEventListener("click", (e) => {
    const fin = e.target.closest("[data-fin]");
    if (fin) { openChart(fin.dataset.fin); return; }
    const tile = e.target.closest("[data-topic]");
    if (tile) {
      state.finTopic = Number(tile.dataset.topic);
      const y = window.scrollY; render(); window.scrollTo(0, y);
      const again = document.querySelector(`[data-topic="${state.finTopic}"]`);
      if (again) again.focus({ preventScroll: true });
      const panel = document.querySelector(".fin-topic");
      if (panel && innerWidth < 720) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    const range = e.target.closest("[data-range]");
    if (range && state.finChart) {
      state.finChart.range = range.dataset.range;
      document.querySelectorAll("[data-range]").forEach((b) => b.setAttribute("aria-pressed", String(b === range)));
      drawChart();
      return;
    }
    if (e.target.closest("[data-close]")) { $("#fin-dlg").close(); return; }
    if (e.target.id === "fin-dlg") { e.target.close(); return; }
    const opener = e.target.closest("[data-open]");
    if (opener) {
      const key = opener.dataset.open;
      state.open[key] = !state.open[key];
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
      const again = document.querySelector(`[data-open="${CSS.escape(key)}"]`);
      if (again) again.focus({ preventScroll: true });
      return;
    }
    const save = e.target.closest("[data-save]");
    if (save) { toggleSave(save.dataset.save); return; }
    if (e.target.closest("[data-more]")) {
      state.shown += PAGE;
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
      return;
    }
    if (e.target.closest("[data-clear]")) {
      state.q = ""; $("#q").value = "";
      state.lang = "all"; store.set("veille.lang", "all");
      document.querySelector('input[name="lang"][value="all"]').checked = true;
      render();
      $("#q").focus();
      return;
    }
    if (e.target.closest("[data-retry]")) {
      state.error = null;
      viewEl.innerHTML = '<div class="skeleton" aria-hidden="true"><span></span><span></span><span></span><span></span></div>';
      load();
    }
  });

  // Image cassée : on la retire proprement
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const leadEl = img.closest(".lead");
    if (leadEl) { leadEl.classList.add("no-media"); img.closest(".media").remove(); }
    else img.remove();
  }, true);

  let timer;
  $("#q").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = e.target.value.trim(); state.shown = PAGE; render(); }, 150);
  });

  document.querySelectorAll('input[name="lang"]').forEach((input) => {
    input.checked = input.value === state.lang;
    input.addEventListener("change", () => { state.lang = input.value; store.set("veille.lang", state.lang); state.shown = PAGE; render(); });
  });

  window.addEventListener("hashchange", () => {
    state.shown = PAGE;
    const view = currentView();
    const prev = scene.view;
    scene.view = view;
    travel(prev, view);
  });

  $("#mark-seen").addEventListener("click", () => {
    state.lastVisit = sessionStart = Date.now();
    store.set("veille.lastVisit", state.lastVisit);
    render();
  });

  // « Nouveau » = paru depuis ta dernière visite
  let sessionStart = Date.now();
  const rememberVisit = () => store.set("veille.lastVisit", sessionStart);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") rememberVisit(); });
  window.addEventListener("pagehide", rememberVisit);

  // Les heures relatives restent justes si l'onglet reste ouvert
  setInterval(() => { if (state.loaded) renderHeader(); }, 60 * 1000);

  /* ---------- Le bandeau : la bannière de la rubrique ----------
     La Veille s'ouvre depuis le panneau News du Centre de contrôle (rafael-201.github.io/#panneau).
     Chaque rubrique a sa bannière (banniere-<rubrique>.webp, 3:1), montrée en entier sous la barre du haut ;
     d'une rubrique à l'autre, la nouvelle bannière se pose en fondu. « ← News » ramène au panneau. */
  const BANNER_RATIO = 2172 / 724;
  const ZONES = {
    une:        { label: "À la une",   kicker: "News" },
    finance:    { label: "Finance",    kicker: "News · Finance" },
    science:    { label: "Science",    kicker: "News · Science" },
    spatial:    { label: "Spatial",    kicker: "News · Spatial" },
    hotellerie: { label: "Hôtellerie", kicker: "News · Hôtellerie" },
  };
  const EXTRA_KICKER = { selections: "News · Mes sélections", alire: "News · À lire" };
  const zoneOf = (view) => (ZONES[view] ? view : "une");
  const bannerOf = (view) => `banniere-${zoneOf(view)}.webp`;

  const scene = { view: currentView(), busy: false };
  const sc = { hero: $("#hero"), heroImg: $("#hero-img"), veil: $("#veil") };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const wide = matchMedia("(min-width: 720px)");

  // Hauteurs : la barre du haut, puis la bannière entière (largeur / 3), puis un peu de fond où le titre se pose.
  const BAR = 64, TAIL = 110;
  function bannerH() {
    const W = sc.hero.clientWidth || innerWidth;
    return Math.round(wide.matches ? Math.min(W / BANNER_RATIO, innerHeight * 0.58) : Math.max(W / BANNER_RATIO, 150));
  }
  const heroH = () => BAR + bannerH() + TAIL;
  function frameHero(view) {
    const bh = bannerH();
    sc.hero.style.height = `${BAR + bh + TAIL}px`;
    sc.hero.style.setProperty("--bar", `${BAR}px`);
    sc.hero.style.setProperty("--bh", `${bh}px`);
    const src = bannerOf(view);
    if (sc.heroImg.getAttribute("src") !== src) sc.heroImg.src = src;
  }

  function zoneText(zone) {
    const sum = zone !== "une" && state.summaries && state.summaries.rubriques && state.summaries.rubriques[zone];
    return (sum && sum.titre) || `Toute l’actualité ${ZONES[zone].label.toLowerCase()}.`;
  }

  function renderRoomHead(view) {
    const z = ZONES[view];
    const found = [...state.cats, ...EXTRA_VIEWS].find((v) => v.id === view);
    $("#room").dataset.cat = view;
    $("#room-kicker").textContent = z ? z.kicker : EXTRA_KICKER[view] || "News";
    $("#room-title").textContent = state.q ? "Résultats" : z ? z.label : found ? found.label : "La Veille";
    let lede = "";
    if (state.q) lede = "";
    else if (view === "une") lede = "L’essentiel de chaque rubrique, résumé chaque matin à partir des articles du jour.";
    else if (z) lede = zoneText(view);
    else if (view === "selections") lede = "Les articles que j’ai choisis et commentés.";
    else if (view === "alire") lede = "Les articles gardés pour plus tard, dans ce navigateur.";
    $("#room-lede").textContent = lede;
  }

  /* ---------- Transitions ---------- */
  function setScene(view) {
    frameHero(view);
    window.scrollTo(0, 0);
  }

  const play = (node, frames, opts) => node.animate(frames, { fill: "forwards", ...opts });
  const done = (a) => a.finished.catch(() => {});

  async function travel(prev, view) {
    if (prev === view) { render(); return; }
    if (reduced.matches || scene.busy || !state.loaded) {
      render(); setScene(view);
      $("#contenu").focus({ preventScroll: true });
      return;
    }
    scene.busy = true;
    try { await pan(prev, view); } finally { scene.busy = false; }
  }

  // D'une rubrique à l'autre : la nouvelle bannière se pose en fondu sur l'ancienne, avec un léger recul.
  async function pan(prev, view) {
    window.scrollTo({ top: 0, behavior: "instant" });
    const body = $("#room-body"), head = $(".room-head");
    const next = sc.heroImg.cloneNode();
    next.removeAttribute("id");
    next.src = bannerOf(view);
    const ready = next.decode ? next.decode().catch(() => {}) : Promise.resolve();
    await Promise.all([ready, ...[body, head].map((n) => done(play(n, [{ opacity: 1 }, { opacity: 0 }], { duration: 160 })))]);
    render();
    const moves = [];
    if (zoneOf(prev) !== zoneOf(view)) {
      sc.heroImg.after(next);
      moves.push(done(play(next, [{ opacity: 0, transform: "scale(1.06)" }, { opacity: 1, transform: "none" }], { duration: 800, easing: "cubic-bezier(.3,0,.15,1)" })));
    }
    [head, body].forEach((n, i) => moves.push(done(play(n, [{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], { duration: 600, delay: 260 + i * 90, easing: "cubic-bezier(.2,.8,.2,1)" }))));
    await Promise.all(moves);
    // Si on a changé de rubrique pendant le fondu, c'est la dernière choisie qui compte (scene.view),
    // pas celle où ce fondu allait : sinon l'ancienne bannière revenait par-dessus la nouvelle rubrique.
    if (next.isConnected) {
      if (scene.view === view) { sc.heroImg.src = next.src; await (sc.heroImg.decode ? sc.heroImg.decode().catch(() => {}) : null); }
      next.remove();
    }
    frameHero(scene.view);
    [head, body].forEach((n) => n.getAnimations().forEach((x) => x.cancel()));
    $("#contenu").focus({ preventScroll: true });
  }

  // Arrivée depuis le panneau : le Centre de contrôle a plongé dans la case et fini au noir ;
  // ici on repart du noir, la case se pose dans le bandeau et le texte monte.
  function arrive() {
    if (reduced.matches) return;
    const drift = $(".hero-drift");
    drift.animate([{ transform: "scale(1.16)" }, { transform: "scale(1)" }], { duration: 1500, easing: "cubic-bezier(.2,.7,.1,1)", composite: "add" });
    sc.veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 750, easing: "ease-out", fill: "forwards" });
    $("#room").classList.add("is-entering");
    setTimeout(() => $("#room").classList.remove("is-entering"), 1400);
  }

  // « ← News » : retour au panneau en passant par le noir, comme à l'aller
  $("#back").addEventListener("click", (e) => {
    if (reduced.matches || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    const href = e.currentTarget.href;
    const a = sc.veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: "ease-in", fill: "forwards" });
    a.finished.then(() => { location.href = href; }, () => { location.href = href; });
  });
  // Retour arrière vers cette page gardée en mémoire : le voile ne doit pas rester noir
  addEventListener("pageshow", (e) => { if (e.persisted) sc.veil.getAnimations().forEach((a) => a.cancel()); });

  let resizeTimer;
  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (!scene.busy) frameHero(scene.view); }, 120);
  });

  // Bandeau : la barre du haut prend un fond une fois qu'on a défilé
  addEventListener("scroll", () => { document.body.classList.toggle("scrolled", scrollY > heroH() - 120); }, { passive: true });

  render();
  setScene(scene.view);
  arrive();
  load();
  // Les autres bannières se chargent en fond, pour des fondus sans attente
  setTimeout(() => Object.keys(ZONES).forEach((z) => { const im = new Image(); im.src = bannerOf(z); }), 1500);
})();
