#!/usr/bin/env python3
"""La Veille — page Finance : chiffres clés, historique pour les graphiques, mouvements inhabituels.

Lit indicateurs.json, interroge chaque source officielle ou de marché, et écrit :
  finance.json        les chiffres du tableau de bord (dernière valeur, variation, petite courbe) et les mouvements du jour
  finance-histo.json  l'historique utilisé par les graphiques (chargé seulement quand on clique sur un chiffre)

Si une source ne répond pas, on garde la dernière valeur connue (marquée « stale ») : la page ne perd jamais un chiffre.
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from statistics import pstdev
from zoneinfo import ZoneInfo

ROOT = Path(__file__).parent
CONFIG = ROOT / "indicateurs.json"
OUT = ROOT / "finance.json"
HISTO = ROOT / "finance-histo.json"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
# Yahoo répond « trop de requêtes » à un navigateur sans cookies : on s'annonce comme le lecteur de La Veille (comme fetch_feeds.py)
UA_YAHOO = "Mozilla/5.0 (compatible; VeillePerso/1.0; lecteur RSS personnel)"
TODAY = datetime.now(timezone.utc).date()
START_5Y = TODAY - timedelta(days=5 * 366)
SPARK_DAILY, SPARK_MONTHLY = 66, 24          # ~3 mois de séances, 2 ans de mois
MOVER_MIN, MOVERS_MAX = 2.2, 6               # seuil : 2,2 fois la variation habituelle
STARTED = time.monotonic()
BUDGET = 330                                 # secondes : au-delà, on garde les valeurs d'hier pour ce qui reste

Series = list  # [(date ISO, float)], trié


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def fetch(url: str, *, tries: int = 2, timeout: int = 25, pause: float = 3, ua: str = UA) -> str:
    last = None
    for k in range(tries):
        if time.monotonic() - STARTED > BUDGET:
            raise RuntimeError("temps écoulé, valeur d'hier conservée")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json, */*"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            last = e
            if e.code not in (429, 500, 502, 503, 504):
                break
        except Exception as e:  # réseau, délai dépassé
            last = e
        time.sleep(pause * (k + 1))
    raise RuntimeError(f"{url[:90]} : {last}")


def num(x) -> float | None:
    try:
        v = float(str(x).replace(",", "."))
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def clean(points) -> Series:
    seen = {}
    for d, v in points:
        if v is not None:
            seen[d] = v
    return sorted(seen.items())


# ---------- Sources ----------

_YAHOO_LOCK = threading.Lock()
_YAHOO_LAST = [0.0]


def src_yahoo(symbol: str, rng: str = "5y") -> tuple[Series, dict]:
    """Yahoo limite les rafales : une requête à la fois, ~1 s d'écart, et 20 s d'attente après un refus."""
    body = None
    for k in range(3):
        host = "query1" if k % 2 == 0 else "query2"
        url = f"https://{host}.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?range={rng}&interval=1d"
        with _YAHOO_LOCK:
            wait = _YAHOO_LAST[0] + 0.4 - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            try:
                body = fetch(url, tries=1, timeout=20, ua=UA_YAHOO)
            except RuntimeError as exc:
                if "429" not in str(exc) or time.monotonic() - STARTED > BUDGET:
                    raise
            finally:
                _YAHOO_LAST[0] = time.monotonic()
        if body:
            break
        time.sleep(20)
    if not body:
        raise RuntimeError(f"Yahoo refuse {symbol} (trop de requêtes)")
    res = json.loads(body)["chart"]["result"][0]
    meta = res["meta"]
    tz = ZoneInfo(meta.get("exchangeTimezoneName") or "UTC")
    pts = [(datetime.fromtimestamp(t, tz).date().isoformat(), num(c))
           for t, c in zip(res.get("timestamp") or [], res["indicators"]["quote"][0].get("close") or [])]
    s = clean(pts)
    # La séance du jour encore ouverte n'est pas une clôture : on l'écarte (sauf pour les cryptos, qui cotent en continu)
    now = datetime.now(tz)
    if s and not symbol.endswith("-USD") and s[-1][0] == now.date().isoformat() and now.hour < 18:
        s = s[:-1]
    return s, {"currency": meta.get("currency")}


def src_fred(sid: str) -> Series:
    text = fetch(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={START_5Y.isoformat()}", tries=2, pause=5)
    rows = list(csv.reader(io.StringIO(text)))
    return clean((r[0], num(r[1])) for r in rows[1:] if len(r) >= 2)


def src_ecb(key: str) -> Series:
    """API de la BCE (lente : on lui laisse du temps)."""
    text = fetch(f"https://data-api.ecb.europa.eu/service/data/{key}?format=csvdata&startPeriod={START_5Y.isoformat()}", tries=1, timeout=90)
    rows = list(csv.reader(io.StringIO(text)))
    h = rows[0]
    it, iv = h.index("TIME_PERIOD"), h.index("OBS_VALUE")
    return clean((r[it], num(r[iv])) for r in rows[1:] if len(r) > iv)


def src_nyfed() -> tuple[Series, dict]:
    """Fourchette cible de la Fed, publiée chaque jour avec le taux effectif par la Fed de New York."""
    url = f"https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate={START_5Y.isoformat()}&endDate={TODAY.isoformat()}"
    rates = json.loads(fetch(url))["refRates"]
    pts = [(r["effectiveDate"], num(r.get("targetRateTo"))) for r in rates]
    s = clean(pts)
    last = max(rates, key=lambda r: r["effectiveDate"])
    return s, {"bas": num(last.get("targetRateFrom"))}


_UST: dict[int, dict] = {}


def src_ust(col: str) -> Series:
    """Courbe des taux du Trésor américain (fichier officiel, un par année). col = « 10 Yr », ou « 10-2 » pour la pente en pb."""
    for y in range(START_5Y.year, TODAY.year + 1):
        if y in _UST:
            continue
        url = ("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
               f"{y}/all?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv")
        rows = list(csv.DictReader(io.StringIO(fetch(url, timeout=30))))
        _UST[y] = {datetime.strptime(r["Date"], "%m/%d/%Y").date().isoformat(): r for r in rows}
    out = []
    for y in sorted(_UST):
        for d, r in _UST[y].items():
            if col == "10-2":
                a, b = num(r.get("10 Yr")), num(r.get("2 Yr"))
                out.append((d, None if a is None or b is None else round((a - b) * 100, 1)))
            else:
                out.append((d, num(r.get(col))))
    return clean(out)


def src_bls_yoy(series: str) -> Series:
    """Indice des prix américain (BLS), converti en glissement sur un an."""
    data = json.loads(fetch(f"https://api.bls.gov/publicAPI/v1/timeseries/data/{series}?startyear={START_5Y.year - 1}&endyear={TODAY.year}"))
    pts = []
    for r in data["Results"]["series"][0]["data"]:
        if r.get("period", "").startswith("M") and r["period"] != "M13":
            pts.append((f"{r['year']}-{r['period'][1:]}-01", num(r["value"])))
    return yoy(clean(pts))


def src_bbk(key: str) -> Series:
    flow, _, k = key.partition("/")
    text = fetch(f"https://api.statistiken.bundesbank.de/rest/data/{flow}/{k}?format=csv&lang=en&startPeriod={START_5Y.isoformat()}")
    return clean((m.group(1), num(m.group(2))) for m in re.finditer(r"^(\d{4}-\d{2}-\d{2}),([-\d.]+),", text, re.M))


_SNB_CACHE: dict[str, str] = {}


def src_snb(code: str, cube: str = "snbgwdzid") -> Series:
    if cube not in _SNB_CACHE:
        _SNB_CACHE[cube] = fetch(f"https://data.snb.ch/api/cube/{cube}/data/csv/en")
    out = []
    for line in _SNB_CACHE[cube].splitlines():
        f = [x.strip().strip('"') for x in line.split(";")]
        if len(f) == 3 and f[1] == code and f[0] >= START_5Y.isoformat():
            out.append((f[0], num(f[2])))
    return clean(out)


def src_boe(code: str) -> Series:
    url = ("https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes"
           f"&Datefrom={START_5Y.strftime('%d/%b/%Y')}&Dateto=now&SeriesCodes={code}&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N")
    rows = list(csv.reader(io.StringIO(fetch(url))))
    out = []
    for r in rows[1:]:
        try:
            out.append((datetime.strptime(r[0].strip(), "%d %b %Y").date().isoformat(), num(r[1])))
        except (ValueError, IndexError):
            pass
    return clean(out)


_MES = {"Ene": 1, "Feb": 2, "Mar": 3, "Abr": 4, "May": 5, "Jun": 6, "Jul": 7, "Ago": 8, "Sep": 9, "Set": 9, "Oct": 10, "Nov": 11, "Dic": 12}


def src_bcrp(code: str) -> Series:
    monthly = code.endswith("M")
    start = f"{START_5Y.year}-{START_5Y.month}" if monthly else START_5Y.isoformat()
    end = f"{TODAY.year}-{TODAY.month}" if monthly else TODAY.isoformat()
    data = json.loads(fetch(f"https://estadisticas.bcrp.gob.pe/estadisticas/series/api/{code}/json/{start}/{end}/esp"))
    out = []
    for p in data.get("periods", []):
        name, vals = p.get("name", ""), p.get("values") or []
        try:
            if monthly:                     # « Nov.2026 »
                m, y = name.split(".")
                d = date(int(y), _MES[m[:3]], 1)
            else:                           # « 18.Dic.26 »
                dd, m, yy = name.split(".")
                d = date(2000 + int(yy), _MES[m[:3]], int(dd))
        except (ValueError, KeyError):
            continue
        out.append((d.isoformat(), num(vals[0]) if vals else None))
    return clean(out)


def src_eurostat(spec: str) -> Series:
    ds, _, query = spec.partition("?")
    since = f"{START_5Y.year}-{START_5Y.month:02d}"
    j = json.loads(fetch(f"https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/{ds}?{query}&sinceTimePeriod={since}"))
    # JSON-stat : toutes les dimensions sauf le temps sont filtrées à une seule valeur, l'indice plat = l'indice du temps
    sizes = dict(zip(j["id"], j["size"]))
    if any(n != 1 for k, n in sizes.items() if k != "time"):
        raise ValueError(f"filtre Eurostat incomplet : {sizes}")
    times = j["dimension"]["time"]["category"]["index"]
    vals = j.get("value", {})
    return clean((f"{t}-01" if len(t) == 7 else t, num(vals.get(str(i)))) for t, i in times.items())


def yoy(s: Series) -> Series:
    by = dict(s)
    out = []
    for d, v in s:
        y, m = int(d[:4]), int(d[5:7])
        prev = by.get(f"{y - 1}-{m:02d}-01")
        if prev:
            out.append((d, round((v / prev - 1) * 100, 2)))
    return out


def ecart_mensuel(pair: str) -> Series:
    a, b = pair.split("-")
    sa = dict(src_eurostat(f"irt_lt_mcby_m?geo={a}&int_rt=MCBY"))
    sb = dict(src_eurostat(f"irt_lt_mcby_m?geo={b}&int_rt=MCBY"))
    return [(d, round((sa[d] - sb[d]) * 100, 1)) for d in sorted(sa) if d in sb]


def load_series(item: dict) -> tuple[Series, dict]:
    kind, _, arg = item["src"].partition(":")
    extra = {}
    if kind == "yahoo":
        s, extra = src_yahoo(arg)
    elif kind == "fred":
        s = src_fred(arg)
    elif kind == "fredyoy":
        s = yoy(src_fred(arg))
    elif kind == "fedrange":
        up = src_fred("DFEDTARU")
        time.sleep(2)
        lo = dict(src_fred("DFEDTARL"))
        s = up
        if up and up[-1][0] in lo:
            extra["bas"] = lo[up[-1][0]]
    elif kind == "ecb":
        s = src_ecb(arg)
    elif kind == "nyfed":
        s, extra = src_nyfed()
    elif kind == "ust":
        s = src_ust(arg)
    elif kind == "blsyoy":
        s = src_bls_yoy(arg)
    elif kind == "bbk":
        s = src_bbk(arg)
    elif kind == "snb":
        s = src_snb(arg)
    elif kind == "boe":
        s = src_boe(arg)
    elif kind == "bcrp":
        s = src_bcrp(arg)
    elif kind == "eurostat":
        s = src_eurostat(arg)
    elif kind == "ecart_mensuel":
        s = ecart_mensuel(arg)
    else:
        raise ValueError(f"source inconnue : {item['src']}")
    k = item.get("echelle")
    if k:
        s = [(d, v * k) for d, v in s]
    if not s:
        raise ValueError("aucune donnée")
    return s, extra


# ---------- Calculs ----------

def is_monthly(s: Series) -> bool:
    return len(s) >= 3 and all(d.endswith("-01") for d, _ in s[-3:]) and s[-1][0][:7] != s[-2][0][:7]


def change(kind: str, last: float, prev: float | None) -> float | None:
    if prev is None:
        return None
    if kind == "pct":
        return round((last / prev - 1) * 100, 2) if prev else None
    if kind == "pb":   # les taux sont en %, l'écart en points de base ; les séries déjà en pb ne changent pas d'unité
        return round(last - prev, 1)
    return round(last - prev, 2)


def thin(s: Series, keep_daily: int = 400) -> Series:
    """Historique allégé : chaque séance sur ~18 mois, puis un point par semaine."""
    if len(s) <= keep_daily:
        return s
    old, recent = s[:-keep_daily], s[-keep_daily:]
    return old[::5] + recent


def rnd(v: float) -> float:
    a = abs(v)
    return round(v, 6 if a < 1 else 4 if a < 100 else 2)


def build_item(item: dict, s: Series, extra: dict) -> dict:
    monthly = is_monthly(s)
    last_d, last = s[-1]
    prev = s[-2][1] if len(s) >= 2 else None
    var_kind = item.get("var", "pct")
    if var_kind == "pb" and item.get("unite") == "%":
        var = None if prev is None else round((last - prev) * 100, 1)
    else:
        var = change(var_kind, last, prev)
    age = (TODAY - date.fromisoformat(last_d)).days
    out = {
        "id": item["id"], "nom": item["nom"], "detail": item.get("detail", ""),
        "valeur": rnd(last), "date": last_d, "freq": "mensuel" if monthly else "quotidien",
        "var": var, "var_type": var_kind, "unite": item.get("unite", ""), "dec": item.get("dec", 2),
        "spark": [rnd(v) for _, v in s[-(SPARK_MONTHLY if monthly else SPARK_DAILY):]],
        "direct": item.get("direct"), "source": item.get("source", ""),
        "stale": age > (100 if monthly else 7),
    }
    if "bas" in extra:
        out["bas"] = extra["bas"]
    return out


def mover_score(s: Series, kind: str, factor: float = 100) -> dict | None:
    """Ampleur du dernier mouvement (1 séance, ou 5 séances) rapportée à la variation habituelle des 60 séances d'avant."""
    if len(s) < 70:
        return None
    vals = [v for _, v in s]
    if kind == "pct":
        if min(vals[-66:]) <= 0:
            return None
        r = [math.log(vals[i] / vals[i - 1]) for i in range(len(vals) - 65, len(vals))]
    else:
        r = [vals[i] - vals[i - 1] for i in range(len(vals) - 65, len(vals))]
    base = r[:-5]
    sigma = pstdev(base)
    if sigma <= 0:
        return None
    z1 = r[-1] / sigma
    z5 = sum(r[-5:]) / (sigma * math.sqrt(5))
    use5 = abs(z5) * 0.9 > abs(z1)
    z = z5 if use5 else z1
    move = (vals[-1] / vals[-6] - 1) * 100 if (use5 and kind == "pct") else (vals[-1] / vals[-2] - 1) * 100 if kind == "pct" \
        else (vals[-1] - vals[-6]) * factor if use5 else (vals[-1] - vals[-2]) * factor
    return {"z": round(z, 2), "horizon": "5 séances" if use5 else "1 séance", "move": round(move, 2)}


# ---------- Programme ----------

def main() -> int:
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    previous = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    prev_items = {it["id"]: it for g in previous.get("groupes", []) for it in g.get("items", [])}
    prev_histo = json.loads(HISTO.read_text(encoding="utf-8")) if HISTO.exists() else {}

    items = [(g, it) for g in cfg["groupes"] for it in g["items"]]
    # FRED limite les appels rapprochés : ses séries passent l'une après l'autre, le reste en parallèle
    fred_like = [x for x in items if x[1]["src"].split(":")[0] in ("fred", "fredyoy", "fedrange")]
    yahoo = [x for x in items if x[1]["src"].startswith("yahoo:")]
    others = [x for x in items if x not in fred_like and x not in yahoo]
    results: dict[str, tuple] = {}

    durees = {}

    def run(pair):
        g, it = pair
        t0 = time.monotonic()
        try:
            try:
                s, extra = load_series(it)
            except Exception as first:
                if not it.get("repli"):
                    raise
                log(f"  … {it['id']} : {first} ; on essaie {it['repli']}")
                s, extra = load_series({**it, "src": it["repli"]})
            return it["id"], (s, extra, None)
        except Exception as exc:
            return it["id"], (None, None, str(exc)[:200])
        finally:
            durees[it["id"]] = round(time.monotonic() - t0, 1)

    def run_yahoo_lane():
        return [run(p) for p in yahoo]

    def run_fred_lane():
        out = []
        for p in fred_like:
            out.append(run(p))
            time.sleep(2)
        return out

    with ThreadPoolExecutor(max_workers=6) as pool:
        lanes = [pool.submit(run_yahoo_lane), pool.submit(run_fred_lane)]
        for k, v in pool.map(run, others):
            results[k] = v
        for lane in lanes:
            for k, v in lane.result():
                results[k] = v

    groupes, histo, erreurs, series_for_moves = [], {}, [], {}
    for g in cfg["groupes"]:
        out_items = []
        for it in g["items"]:
            s, extra, err = results[it["id"]]
            if err or not s:
                erreurs.append({"id": it["id"], "erreur": err or "vide"})
                log(f"  ! {it['id']:<12} {err}")
                if it["id"] in prev_items:
                    out_items.append({**prev_items[it["id"]], "stale": True})
                    if it["id"] in prev_histo:
                        histo[it["id"]] = prev_histo[it["id"]]
                continue
            built = build_item(it, s, extra)
            out_items.append(built)
            histo[it["id"]] = [[d, rnd(v)] for d, v in thin(s)]
            if built["freq"] == "quotidien" and not built["stale"]:
                series_for_moves[it["id"]] = (it["nom"], g["nom"], s, it.get("var", "pct"), it.get("direct"), it.get("unite", ""))
            log(f"  ok {it['id']:<12} {built['valeur']:>12} {built['date']}  {built['freq']}")
        groupes.append({"id": g["id"], "nom": g["nom"], "items": out_items})

    # Panier : on n'a besoin que d'un an pour juger d'un mouvement
    def run_basket(row):
        sym, name, fam = row
        try:
            if time.monotonic() - STARTED > BUDGET:
                raise RuntimeError("temps écoulé")
            s, _ = src_yahoo(sym, "1y")
            return sym, name, fam, s
        except Exception as exc:
            log(f"  ! panier {sym}: {exc}")
            return sym, name, fam, None

    with ThreadPoolExecutor(max_workers=1) as pool:
        for sym, name, fam, s in pool.map(run_basket, cfg.get("panier", [])):
            if s:
                key = "p:" + sym
                series_for_moves[key] = (name, fam, s, "pct", f"https://www.tradingview.com/symbols/{tv_symbol(sym)}/", "")

    latest = max((s[-1][0] for _, _, s, _, _, _ in series_for_moves.values()), default=TODAY.isoformat())
    cands = []
    for key, (name, fam, s, kind, direct, unite) in series_for_moves.items():
        if (date.fromisoformat(latest) - date.fromisoformat(s[-1][0])).days > 4:
            continue
        sc = mover_score(s, kind, 100 if unite == "%" else 1)
        if sc and abs(sc["z"]) >= MOVER_MIN:
            cands.append((abs(sc["z"]), key, name, fam, s, kind, direct, unite, sc))
    cands.sort(reverse=True)
    mouvements, fams = [], {}
    for _, key, name, fam, s, kind, direct, unite, sc in cands:
        if fams.get(fam, 0) >= 2:          # pas plus de deux mouvements de la même famille, pour varier
            continue
        fams[fam] = fams.get(fam, 0) + 1
        mid = key.replace("p:", "p_").replace("^", "").replace("=", "").replace(".", "_")
        mouvements.append({
            "id": mid, "ref": key if not key.startswith("p:") else None, "nom": name, "famille": fam,
            "valeur": rnd(s[-1][1]), "date": s[-1][0], "horizon": sc["horizon"], "move": sc["move"],
            "move_type": "pct" if kind == "pct" else "pb", "ratio": round(abs(sc["z"]), 1),
            "spark": [rnd(v) for _, v in s[-SPARK_DAILY:]], "direct": direct, "unite": unite,
        })
        if key.startswith("p:"):
            histo[mid] = [[d, rnd(v)] for d, v in s]
        if len(mouvements) >= MOVERS_MAX:
            break

    stamp = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    OUT.write_text(json.dumps({"generated_at": stamp, "groupes": groupes, "mouvements": mouvements, "erreurs": erreurs,
                                "durees": durees, "duree_totale": round(time.monotonic() - STARTED)},
                              ensure_ascii=False, indent=1), encoding="utf-8")
    HISTO.write_text(json.dumps({"generated_at": stamp, "series": histo}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    log(f"finance.json : {sum(len(g['items']) for g in groupes)} chiffres, {len(mouvements)} mouvements, {len(erreurs)} erreurs")
    return 0


TV = {"^GDAXI": "XETR-DAX", "^FTSE": "FTSE-UKX", "FTSEMIB.MI": "INDEX-FTSEMIB", "^IBEX": "BME-IBC", "^STOXX": "STOXX-SXXP",
      "^RUT": "TVC-RUT", "^DJI": "TVC-DJI", "^N225": "TVC-NI225", "^HSI": "TVC-HSI", "000001.SS": "SSE-000001", "^KS11": "KRX-KOSPI",
      "^BSESN": "BSE-SENSEX", "^BVSP": "BMFBOVESPA-IBOV", "^MXX": "BMV-ME", "AC.PA": "EURONEXT-AC", "IHG.L": "LSE-IHG",
      "DX-Y.NYB": "TVC-DXY", "CL=F": "NYMEX-CL1!", "NG=F": "NYMEX-NG1!", "SI=F": "COMEX-SI1!", "PL=F": "NYMEX-PL1!", "ZW=F": "CBOT-ZW1!",
      "ZC=F": "CBOT-ZC1!", "ZS=F": "CBOT-ZS1!", "KC=F": "ICEUS-KC1!", "CC=F": "ICEUS-CC1!", "SB=F": "ICEUS-SB1!",
      "ETH-USD": "ETHUSD", "SOL-USD": "SOLUSD"}


def tv_symbol(sym: str) -> str:
    if sym in TV:
        return TV[sym]
    if sym.endswith("=X"):
        return sym[:-2]
    return sym


if __name__ == "__main__":
    sys.exit(main())
