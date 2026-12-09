"""Calques du hall, à relancer si l'illustration ou les zones changent :
- lumiere-<pièce>.webp : la source éclaircie (allumée), recadrée sur la source (cadres : LIGHT_BOXES dans app.js) ;
- eteinte-<pièce>.webp : la même source assombrie (éteinte) ;
- ombre-<pièce>.webp : tout le hall assombri sauf la pièce survolée, bord fondu (zones lues dans index.html).
Préparés à l'avance pour que le navigateur n'ait qu'à les faire apparaître en fondu (animation fluide).

Chaque calque reprend l'illustration éclaircie, découpée au contour exact des sources de lumière
de la pièce (lanternes, abat-jour, fioles, écrans, lune, lustre), avec un léger halo collé à la source.
Le site affiche le calque quand la pièce est survolée ; éteint, le même contour sert à assombrir la source.

Usage : python3 lumieres.py   (nécessite Pillow ; lit bibliotheque.webp et index.html)
"""
import json
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

SRC = "bibliotheque.webp"
SS = 4  # suréchantillonnage pour des bords nets

# Formes en pixels de l'illustration (1672 × 941).
# ("ellipse", cx, cy, rx, ry, angle) · ("poly", [(x, y), ...]) ; force = part de lumière (0 à 1)
ROOMS = {
    "hall": {  # les trois lanternes centrales
        "glow": (255, 178, 118), "halo": 10, "halo_alpha": 0.42,
        "shapes": [
            (("ellipse", 797, 150, 66, 57, 0), 1.0), (("poly", [(781, 204), (813, 204), (811, 219), (783, 219)]), 1.0),
            (("ellipse", 947, 214, 46, 42, 0), 1.0), (("poly", [(935, 253), (959, 253), (957, 264), (937, 264)]), 1.0),
            (("ellipse", 788, 350, 36, 30, 0), 1.0), (("poly", [(778, 377), (798, 377), (797, 386), (779, 386)]), 1.0),
        ],
    },
    "une": {  # lampe de bureau : dessous de l'abat-jour, ampoule, cône sur le pupitre
        "glow": (255, 204, 150), "halo": 8, "halo_alpha": 0.4,
        "shapes": [
            (("ellipse", 865, 600, 35, 7, 0), 1.0),
            (("ellipse", 864, 602, 9, 7, 0), 1.0),
            (("poly", [(834, 606), (896, 606), (962, 700), (770, 700)]), 0.32),
        ],
    },
    "science": {  # erlenmeyer, ballon, petites fioles
        "glow": (255, 96, 76), "halo": 9, "halo_alpha": 0.45,
        "shapes": [
            (("poly", [(412, 249), (424, 249), (424, 281), (447, 333), (444, 340), (397, 340), (393, 333), (412, 281)]), 1.0),
            (("ellipse", 584, 329, 24, 22, 0), 1.0), (("poly", [(576, 270), (591, 270), (592, 310), (575, 310)]), 0.8),
            (("poly", [(303, 262), (315, 262), (318, 340), (300, 340)]), 0.55),
            (("poly", [(326, 270), (338, 270), (342, 340), (322, 340)]), 0.55),
        ],
    },
    "finance": {  # trois écrans et la ville derrière la vitre
        "glow": (255, 122, 182), "halo": 8, "halo_alpha": 0.38,
        "shapes": [
            (("poly", [(137, 646), (227, 644), (229, 716), (139, 718)]), 1.0),
            (("poly", [(240, 644), (326, 643), (327, 709), (241, 711)]), 1.0),
            (("poly", [(338, 647), (429, 648), (428, 714), (337, 713)]), 1.0),
            (("poly", [(140, 478), (466, 478), (466, 640), (140, 640)]), 0.4),
        ],
    },
    "spatial": {  # la lune
        "glow": (232, 214, 255), "halo": 10, "halo_alpha": 0.5,
        "shapes": [(("ellipse", 1432, 166, 33, 33, 0), 1.0)],  # lune redessinée ronde (rayon 33)
    },
    "hotellerie": {  # lustre et lampe de la réception
        "glow": (255, 182, 122), "halo": 10, "halo_alpha": 0.42,
        "shapes": [
            (("poly", [(1457, 448), (1585, 448), (1572, 481), (1557, 482), (1549, 505), (1540, 507), (1530, 527),
                       (1512, 527), (1502, 507), (1495, 505), (1487, 482), (1470, 481)]), 1.0),
            (("poly", [(1453, 555), (1488, 555), (1498, 592), (1442, 592)]), 1.0),
        ],
    },
}


def ellipse_points(cx, cy, rx, ry, angle, n=96):
    import math
    a = math.radians(angle)
    pts = []
    for i in range(n):
        t = 2 * math.pi * i / n
        x, y = rx * math.cos(t), ry * math.sin(t)
        pts.append((cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a)))
    return pts


def mask_for(shapes, size):
    W, H = size
    m = Image.new("L", (W * SS, H * SS), 0)
    d = ImageDraw.Draw(m)
    for (kind, *args), strength in shapes:
        pts = ellipse_points(*args) if kind == "ellipse" else args[0]
        d.polygon([(x * SS, y * SS) for x, y in pts], fill=int(255 * strength))
    m = m.resize((W, H), Image.LANCZOS)
    return m.filter(ImageFilter.GaussianBlur(1.6))


def zone_paths():
    """Tracés des pièces cliquables, lus dans index.html (commandes M, L, C, Z absolues)."""
    import re
    html = open("index.html", encoding="utf-8").read()
    out = {}
    for z, d in re.findall(r'data-zone="(\w+)"[^>]*>\s*<path d="([^"]+)"', html):
        tok = re.findall(r"[MLCZ]|-?\d+(?:\.\d+)?", d)
        pts, i, cur = [], 0, (0, 0)
        while i < len(tok):
            c = tok[i]; i += 1
            if c in "ML":
                cur = (float(tok[i]), float(tok[i + 1])); i += 2; pts.append(cur)
            elif c == "C":
                p1 = (float(tok[i]), float(tok[i + 1])); p2 = (float(tok[i + 2]), float(tok[i + 3])); p3 = (float(tok[i + 4]), float(tok[i + 5])); i += 6
                for k in range(1, 25):
                    t = k / 24
                    pts.append(tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c_ + t ** 3 * e
                                     for a, b, c_, e in zip(cur, p1, p2, p3)))
                cur = p3
        out[z] = pts
    return out


def main():
    base = Image.open(SRC).convert("RGB")
    lit = ImageEnhance.Brightness(ImageEnhance.Color(base).enhance(1.18)).enhance(1.6)
    boxes = {}
    for room, cfg in ROOMS.items():
        core = mask_for(cfg["shapes"], base.size)
        # halo serré : la forme floutée, peinte dans la couleur de la source, sous l'objet éclairé
        halo_m = core.filter(ImageFilter.GaussianBlur(cfg["halo"])).point(lambda v: int(v * cfg["halo_alpha"]))
        layer = Image.new("RGBA", base.size, (*cfg["glow"], 0))
        layer.putalpha(halo_m)
        obj = lit.convert("RGBA")
        obj.putalpha(core)
        layer = Image.alpha_composite(layer, obj)
        # recadrage sur la source : de petits calques, bien plus légers à animer qu'une image entière
        x0, y0, x1, y1 = layer.getchannel("A").point(lambda v: 255 if v > 2 else 0).getbbox()
        x0, y0, x1, y1 = max(0, x0 - 2), max(0, y0 - 2), min(base.width, x1 + 2), min(base.height, y1 + 2)
        boxes[room] = [x0, y0, x1 - x0, y1 - y0]
        layer = layer.crop((x0, y0, x1, y1))
        layer.save(f"lumiere-{room}.webp", "WEBP", quality=88, method=6)
        off = Image.new("RGBA", layer.size, (16, 5, 22, 0))
        off.putalpha(layer.getchannel("A").point(lambda v: int(v * 0.78)))
        off.save(f"eteinte-{room}.webp", "WEBP", quality=80, method=6)
        print(room, "ok")
    # à recopier dans LIGHT_BOXES (app.js) si les formes changent
    print("LIGHT_BOXES =", json.dumps(boxes))
    W, H = base.size
    for z, pts in zone_paths().items():
        hole = Image.new("L", (W * SS, H * SS), 0)
        ImageDraw.Draw(hole).polygon([(x * SS, y * SS) for x, y in pts], fill=255)
        hole = hole.resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(30))
        shadow = Image.new("RGBA", (W, H), (12, 4, 18, 0))
        shadow.putalpha(hole.point(lambda v: int((255 - v) * 0.62)))
        shadow.save(f"ombre-{z}.webp", "WEBP", quality=80, method=6)
        print("ombre", z, "ok")


if __name__ == "__main__":
    main()
