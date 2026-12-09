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
    topics: [], regions: [], indices: [], open: {}, summaries: null,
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
    return "hall";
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

  function viewCategory(id) {
    const cat = state.cats.find((c) => c.id === id);
    const items = filtered(id, { withTopics: !!state.q });
    const topicBlocks = state.q ? "" : state.topics.filter((t) => t.cat === id).map(topicBlock).join("");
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
      : `<p class="small-empty">${topic.id === "marches" ? "Pas d’actualité récente." : "Rien de repéré ces 30 derniers jours."}</p>`;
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
    $("#hall-today").textContent = fmtLongDate.format(new Date());
    $("#hall-updated").textContent = state.generatedAt ? ` · mis à jour ${relative(new Date(state.generatedAt))}` : "";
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
    renderHall();
    if (view === "hall") { document.title = "La Veille"; return; }
    const found = [...state.cats, ...EXTRA_VIEWS].find((v) => v.id === view);
    document.title = view === "une" || !found ? "La Veille" : `${found.label} · La Veille`;
    renderRoomHead(view);
    viewEl.innerHTML =
      view === "une" ? viewFront()
      : view === "selections" ? viewSelections()
      : view === "alire" ? viewSaved()
      : viewCategory(view);
  }

  /* ---------- Données ---------- */
  async function getJSON(path) {
    const res = await fetch(path, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${path} : erreur ${res.status}`);
    return res.json();
  }

  function apply({ news, launches, selections, status, markets, summaries, previewLastVisit }) {
    if (previewLastVisit && !state.lastVisit) state.lastVisit = previewLastVisit;
    state.cats = news.categories || [];
    state.topics = news.topics || [];
    state.regions = news.regions || [];
    state.indices = (markets && markets.indices) || [];
    state.summaries = summaries || null;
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
    const [news, launches, selections, status, markets, summaries] = await Promise.allSettled([
      getJSON("news.json"), getJSON("launches.json"), getJSON("selections.json"), getJSON("status.json"),
      getJSON("markets.json"), getJSON("summaries.json"),
    ]);
    if (news.status === "rejected") {
      state.error = news.reason && news.reason.message ? news.reason.message : "erreur inconnue";
      render();
      return;
    }
    const val = (r) => (r.status === "fulfilled" ? r.value : null);
    apply({ news: news.value, launches: val(launches), selections: val(selections), status: val(status), markets: val(markets), summaries: val(summaries) });
    render();
    if (scene.view !== "hall") frameHero(scene.view);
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

  /* ---------- Le hall : l'illustration et ses cinq pièces ----------
     Chaque pièce de l'image ouvre une rubrique. Au clic, la « caméra » plonge dans la pièce,
     puis la rubrique prend le relais avec le même cadrage en bandeau. Le retour fait l'inverse. */
  const IMG_W = 1672, IMG_H = 941;
  const ZONES = {
    une:        { label: "À la une",   kicker: "Le salon de lecture",  box: [530, 400, 760, 500], at: [908, 400] },
    finance:    { label: "Finance",    kicker: "La salle des marchés", box: [0, 400, 500, 440],   at: [250, 420] },
    science:    { label: "Science",    kicker: "Le laboratoire",       box: [150, 20, 560, 330],  at: [430, 60] },
    spatial:    { label: "Spatial",    kicker: "L’observatoire",       box: [990, 20, 660, 360],  at: [1320, 60] },
    hotellerie: { label: "Hôtellerie", kicker: "Le grand hôtel",       box: [1290, 400, 382, 380], at: [1480, 420] },
  };
  const ZONE_ORDER = ["une", "finance", "science", "spatial", "hotellerie"];
  // Lumières : un calque par pièce (lumiere-<pièce>.webp, produit par lumieres.py), découpé au contour exact
  // des sources. « hall » = les lanternes centrales, seules allumées quand aucune pièce n'est survolée.
  const LIGHT_ROOMS = ["hall", "une", "finance", "science", "spatial", "hotellerie"];
  // Cadre [x, y, largeur, hauteur] de chaque calque de lumière dans l'illustration (donné par lumieres.py)
  const LIGHT_BOXES = {"hall": [711, 73, 302, 333], "une": [763, 576, 206, 137], "science": [283, 232, 343, 137], "finance": [120, 464, 360, 271], "spatial": [1378, 112, 108, 108], "hotellerie": [1425, 427, 176, 186]};
  const EXTRA_KICKER = { selections: "Le bureau", alire: "La pile à lire" };
  const zoneOf = (view) => (ZONES[view] ? view : "une");

  const scene = { view: currentView(), busy: false, lean: null, mx: 0, my: 0 };
  const sc = {
    hall: $("#hall"), room: $("#room"), stage: $("#stage"), cam: $("#cam"), zones: $("#zones"),
    shadows: $("#shadows"), label: $("#hall-label"), doors: $("#doors"), hero: $("#hero"), heroImg: $("#hero-img"),
  };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const wide = matchMedia("(min-width: 720px)");
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)");

  // Cadrage : place la boîte [x, y, w, h] de l'image au centre d'un cadre W × H, sans jamais laisser de vide.
  function fit(box, W, H, max = 2.4) {
    const [x, y, w, h] = box || [0, 0, IMG_W, IMG_H];
    const floor = Math.max(W / IMG_W, H / IMG_H);
    const s = Math.max(floor, Math.min(Math.max(W / w, H / h), Math.max(max, floor)));
    const tx = Math.min(0, Math.max(W - IMG_W * s, W / 2 - (x + w / 2) * s));
    const ty = Math.min(0, Math.max(H - IMG_H * s, H / 2 - (y + h / 2) * s));
    return { s, tx, ty, css: `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${s.toFixed(4)})` };
  }
  const heroH = () => Math.round(wide.matches ? Math.min(innerHeight * 0.66, 640) : innerHeight * 0.46);
  const stageSize = () => ({ W: sc.stage.clientWidth, H: sc.stage.clientHeight });
  const restFrame = () => { const { W, H } = stageSize(); return fit(null, W, H); };

  function frameHall() {
    sc.cam.style.transform = restFrame().css;
    frameDoors();
  }
  function frameHero(view) {
    const H = heroH();
    sc.hero.style.height = `${H}px`;
    sc.heroImg.style.transform = fit(ZONES[zoneOf(view)].box, sc.hero.clientWidth || innerWidth, H).css;
  }

  /* Pièce éclairée : le reste de l'image s'assombrit, le contour de la pièce s'allume. */
  // Calques préparés à l'avance (lumieres.py) : le navigateur ne fait que des fondus, sans recalcul d'image.
  function buildLights() {
    $("#lights").innerHTML = LIGHT_ROOMS.map((z) => {
      const [x, y, w, h] = LIGHT_BOXES[z];
      const size = `width="${w}" height="${h}"`;
      return `<span class="light" data-z="${z}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">
        <img class="shade" src="eteinte-${z}.webp" ${size} alt="" decoding="async">
        <span class="shine"><img src="lumiere-${z}.webp" ${size} alt="" decoding="async"></span></span>`;
    }).join("");
    // Ombre autour de la pièce survolée : deux calques qui se relaient (fondu enchaîné d'une pièce à l'autre)
    sc.shadows.innerHTML = '<img alt="" width="1672" height="941"><img alt="" width="1672" height="941">';
    sc.shadowImgs = [...sc.shadows.querySelectorAll("img")];
    ZONE_ORDER.forEach((z) => { const im = new Image(); im.src = `ombre-${z}.webp`; if (im.decode) im.decode().catch(() => {}); });
    lightsFor(null);
  }
  let shadowCur = 0;
  function shadowFor(zone) {
    const imgs = sc.shadowImgs;
    if (!imgs) return;
    const cur = imgs[shadowCur];
    if (!zone) { imgs.forEach((im) => im.classList.remove("on")); return; }
    if (cur.classList.contains("on") && cur.dataset.z === zone) return;
    const next = cur.classList.contains("on") ? imgs[1 - shadowCur] : cur;
    if (next.dataset.z !== zone) { next.src = `ombre-${zone}.webp`; next.dataset.z = zone; }
    next.classList.add("on");
    if (next !== cur) cur.classList.remove("on");
    shadowCur = imgs.indexOf(next);
  }
  function lightsFor(zone) {
    const want = zone || "hall";
    $("#lights").querySelectorAll(".light").forEach((el) => {
      const on = el.dataset.z === want;
      el.classList.toggle("on", on);
      el.classList.toggle("off", !on);
    });
    sc.cam.classList.toggle("lit", !!zone);
  }

  function light(zone) {
    lightsFor(zone);
    sc.zones.querySelectorAll(".zone").forEach((a) => a.classList.toggle("is-on", a.dataset.zone === zone));
    sc.doors.querySelectorAll(".door").forEach((d) => d.classList.toggle("is-on", d.dataset.zone === zone));
    sc.zones.classList.toggle("has-focus", !!zone);
    shadowFor(zone);
    scene.lean = zone;
    moveStage();
  }

  function zoneText(zone) {
    const newCount = zone === "une"
      ? state.items.filter(isNew).length
      : state.items.filter((it) => it.cat === zone && isNew(it)).length;
    const sum = zone !== "une" && state.summaries && state.summaries.rubriques && state.summaries.rubriques[zone];
    const lede = zone === "une"
      ? "L’essentiel des quatre rubriques, résumé chaque matin."
      : (sum && sum.titre) || `Toute l’actualité ${ZONES[zone].label.toLowerCase()}.`;
    const kicker = `${ZONES[zone].kicker}${newCount ? ` · ${newCount} nouveau${newCount > 1 ? "x" : ""}` : ""}`;
    return { kicker, lede, newCount };
  }

  function showLabel(zone, clientX, clientY) {
    if (!zone || !wide.matches) { sc.label.classList.remove("show"); return; }
    const t = zoneText(zone);
    $("#hl-kicker").textContent = t.kicker;
    $("#hl-title").textContent = ZONES[zone].label;
    $("#hl-lede").textContent = t.lede;
    let x = clientX, y = clientY;
    if (x == null) { // clavier : sous le haut de la pièce
      const r = sc.zones.querySelector(`[data-zone="${zone}"]`).getBoundingClientRect();
      x = r.left + r.width / 2; y = r.top + Math.min(r.height * 0.35, 160);
    }
    const lw = sc.label.offsetWidth || 320, lh = sc.label.offsetHeight || 120;
    sc.label.style.translate = `${Math.min(innerWidth - lw - 16, Math.max(16, x + 22))}px ${Math.min(innerHeight - lh - 16, Math.max(16, y + 18))}px`;
    sc.label.classList.add("show");
  }

  // Parallaxe douce et léger mouvement de caméra vers la pièce survolée
  function moveStage() {
    if (reduced.matches || scene.busy) return;
    let tx = scene.mx * -14, ty = scene.my * -9, s = 1;
    if (scene.lean && wide.matches) {
      const [x, y, w, h] = ZONES[scene.lean].box;
      const f = restFrame();
      const { W, H } = stageSize();
      const cx = f.tx + (x + w / 2) * f.s, cy = f.ty + (y + h / 2) * f.s;
      tx += (W / 2 - cx) * 0.04; ty += (H / 2 - cy) * 0.04; s = 1.025;
    }
    sc.stage.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${s})`;
  }

  /* Portes : raccourcis sous l'image (liste illustrée sur téléphone). */
  function renderHall() {
    if (!sc.doors.childElementCount) {
      sc.doors.innerHTML = ZONE_ORDER.map((z) => `<a class="door" href="#${z}" data-zone="${z}">
        <span class="door-thumb" aria-hidden="true"><img src="bibliotheque.webp" alt="" width="1672" height="941" decoding="async"></span>
        <span class="door-text"><span class="door-kicker">${esc(ZONES[z].kicker)}</span><span class="door-name">${esc(ZONES[z].label)}</span></span>
        <span class="door-count" hidden></span></a>`).join("");
      frameDoors();
    }
    sc.doors.querySelectorAll(".door").forEach((d) => {
      const n = zoneText(d.dataset.zone).newCount;
      const c = d.querySelector(".door-count");
      c.hidden = !n; c.textContent = n || "";
      c.setAttribute("aria-label", `${n} nouveaux`);
    });
    const saved = $("#hall-saved");
    saved.textContent = state.saved.length || "";
  }
  function frameDoors() {
    sc.doors.querySelectorAll(".door").forEach((d) => {
      const box = d.querySelector(".door-thumb");
      if (!box.clientWidth) return;
      d.querySelector("img").style.transform = fit(ZONES[d.dataset.zone].box, box.clientWidth, box.clientHeight).css;
    });
  }

  function renderRoomHead(view) {
    const z = ZONES[view];
    const found = [...state.cats, ...EXTRA_VIEWS].find((v) => v.id === view);
    $("#room").dataset.cat = view;
    $("#room-kicker").textContent = z ? z.kicker : EXTRA_KICKER[view] || "";
    $("#room-title").textContent = state.q ? "Résultats" : z ? z.label : found ? found.label : "La Veille";
    let lede = "";
    if (state.q) lede = "";
    else if (view === "une") lede = "L’essentiel de chaque rubrique, résumé chaque matin à partir des articles du jour.";
    else if (z) lede = zoneText(view).lede;
    else if (view === "selections") lede = "Les articles que j’ai choisis et commentés.";
    else if (view === "alire") lede = "Les articles gardés pour plus tard, dans ce navigateur.";
    $("#room-lede").textContent = lede;
  }

  /* ---------- Scènes et transitions ---------- */
  function setScene(view) {
    const inHall = view === "hall";
    sc.hall.hidden = !inHall;
    sc.room.hidden = inHall;
    document.body.classList.toggle("in-hall", inHall);
    sc.hall.classList.remove("is-leaving");
    if (inHall) { frameHall(); light(null); }
    else frameHero(view);
    window.scrollTo(0, 0);
  }

  const play = (node, frames, opts) => node.animate(frames, { fill: "forwards", ...opts });
  const done = (a) => a.finished.catch(() => {});
  function settle(node, css) { node.style.transform = css; node.getAnimations().forEach((a) => a.cancel()); }

  async function travel(prev, view) {
    if (prev === view) { render(); return; }
    const toHall = view === "hall", fromHall = prev === "hall";
    if (reduced.matches || scene.busy || !state.loaded) {
      render(); setScene(view);
      if (!toHall) $("#contenu").focus({ preventScroll: true });
      return;
    }
    scene.busy = true;
    try {
      if (fromHall && !toHall) await zoomIn(view);
      else if (!fromHall && toHall) await zoomOut(prev);
      else await pan(prev, view);
    } finally { scene.busy = false; }
  }

  // Hall → pièce : la caméra plonge dans la pièce, puis la rubrique apparaît avec le même cadrage.
  async function zoomIn(view) {
    const zone = zoneOf(view);
    light(zone);
    sc.label.classList.remove("show");
    sc.hall.classList.add("is-leaving");
    sc.stage.style.transform = "none";
    const { W, H } = stageSize();
    const from = sc.cam.style.transform || restFrame().css;
    const to = fit(ZONES[zone].box, W, wide.matches ? heroH() : H).css;
    await done(play(sc.cam, [{ transform: from }, { transform: to }], { duration: 1300, easing: "cubic-bezier(.72,0,.16,1)" }));

    render();
    sc.room.hidden = false;
    document.body.classList.remove("in-hall");
    frameHero(view);
    window.scrollTo(0, 0);
    sc.room.classList.add("is-entering");
    await done(play(sc.hall, [{ opacity: 1 }, { opacity: 0 }], { duration: 520, easing: "ease-out" }));
    sc.hall.hidden = true;
    sc.hall.getAnimations().forEach((a) => a.cancel());
    settle(sc.cam, restFrame().css);
    sc.hall.classList.remove("is-leaving");
    light(null);
    $("#contenu").focus({ preventScroll: true });
    setTimeout(() => sc.room.classList.remove("is-entering"), 1200);
  }

  // Pièce → hall : on retrouve la pièce en gros plan, puis la caméra recule.
  async function zoomOut(prev) {
    const zone = zoneOf(prev);
    window.scrollTo(0, 0);
    sc.hall.hidden = false;
    sc.hall.classList.add("is-leaving");
    sc.stage.style.transform = "none";
    const { W, H } = stageSize();
    const close = fit(ZONES[zone].box, W, wide.matches ? heroH() : H).css;
    settle(sc.cam, close);
    // éclairage de la pièce posé d'un coup, sans fondu, avant que le hall réapparaisse
    sc.cam.classList.add("snap");
    light(zone);
    void sc.cam.offsetWidth;
    sc.cam.classList.remove("snap");
    await done(play(sc.hall, [{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "ease-in" }));
    sc.room.hidden = true;
    document.body.classList.add("in-hall");
    sc.hall.getAnimations().forEach((a) => a.cancel());
    sc.hall.classList.remove("is-leaving");
    const rest = restFrame().css;
    const relight = setTimeout(() => { lightsFor(null); shadowFor(null); }, 380);
    await done(play(sc.cam, [{ transform: close }, { transform: rest }], { duration: 1150, easing: "cubic-bezier(.3,0,.12,1)" }));
    clearTimeout(relight);
    settle(sc.cam, rest);
    light(null);
    render();
    frameDoors();
  }

  // Pièce → pièce : panoramique d'une pièce à l'autre dans le bandeau.
  async function pan(prev, view) {
    const W = sc.hero.clientWidth || innerWidth, H = heroH();
    const a = fit(ZONES[zoneOf(prev)].box, W, H).css, b = fit(ZONES[zoneOf(view)].box, W, H).css;
    window.scrollTo({ top: 0, behavior: "instant" });
    const body = $("#room-body"), head = $(".room-head");
    await Promise.all([body, head].map((n) => done(play(n, [{ opacity: 1 }, { opacity: 0 }], { duration: 160 }))));
    render();
    const moves = [done(play(sc.heroImg, [{ transform: a }, { transform: b }], { duration: 950, easing: "cubic-bezier(.65,0,.2,1)" }))];
    [head, body].forEach((n, i) => moves.push(done(play(n, [{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], { duration: 600, delay: 260 + i * 90, easing: "cubic-bezier(.2,.8,.2,1)" }))));
    await Promise.all(moves);
    settle(sc.heroImg, b);
    [head, body].forEach((n) => n.getAnimations().forEach((x) => x.cancel()));
    $("#contenu").focus({ preventScroll: true });
  }

  /* ---------- Interactions du hall ---------- */
  // Quitter une pièce ne rallume les lanternes qu'après un court délai : en passant d'une pièce
  // à l'autre, la nouvelle pièce prend le relais sans que la lumière centrale clignote entre les deux.
  let leaveTimer = 0;
  const enter = (zone) => { clearTimeout(leaveTimer); if (scene.lean !== zone) light(zone); };
  const leave = () => {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => { if (!scene.busy) { light(null); showLabel(null); } }, 320);
  };
  sc.zones.addEventListener("pointerover", (e) => {
    const a = e.target.closest(".zone");
    if (a && !scene.busy) { enter(a.dataset.zone); showLabel(a.dataset.zone, e.clientX, e.clientY); sc.hall.classList.add("touched"); }
  });
  sc.zones.addEventListener("pointermove", (e) => {
    const a = e.target.closest(".zone");
    if (a && !scene.busy) showLabel(a.dataset.zone, e.clientX, e.clientY);
  });
  sc.zones.addEventListener("pointerout", (e) => {
    if (!e.relatedTarget || !e.relatedTarget.closest || !e.relatedTarget.closest(".zone")) leave();
  });
  sc.zones.addEventListener("focusin", (e) => {
    const a = e.target.closest(".zone");
    if (a) { enter(a.dataset.zone); showLabel(a.dataset.zone); }
  });
  sc.zones.addEventListener("focusout", leave);
  sc.doors.addEventListener("pointerover", (e) => { const d = e.target.closest(".door"); if (d && !scene.busy && wide.matches) enter(d.dataset.zone); });
  sc.doors.addEventListener("pointerout", (e) => { if (!(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".door"))) leave(); });

  addEventListener("pointermove", (e) => {
    if (!finePointer.matches || sc.hall.hidden || scene.busy) return;
    scene.mx = e.clientX / innerWidth - 0.5;
    scene.my = e.clientY / innerHeight - 0.5;
    moveStage();
  }, { passive: true });

  let resizeTimer;
  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (scene.busy) return;
      if (!sc.hall.hidden) frameHall();
      if (!sc.room.hidden) frameHero(scene.view);
    }, 120);
  });

  // Bandeau de pièce : la barre du haut prend un fond une fois qu'on a défilé
  addEventListener("scroll", () => { document.body.classList.toggle("scrolled", scrollY > heroH() - 120); }, { passive: true });

  buildLights();

  // Arrivée dans le hall : la caméra se pose doucement
  if (currentView() === "hall" && !reduced.matches) {
    sc.stage.animate([{ transform: "scale(1.07)", filter: "brightness(.35) blur(2px)" }, { transform: "scale(1)", filter: "none" }],
      { duration: 2200, easing: "cubic-bezier(.2,.7,.1,1)" });
  }

  render();
  setScene(scene.view);
  load();
})();
