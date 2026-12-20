#!/usr/bin/env python3
"""Краток анимиран рилс 1080×1920 (4 секунди, H.264 + тивок звук) во изгледот на kikocredit.com.

Ист изглед како сликите од tools/make_guide_image.py: тегет позадина, бела ознака со маскотата
Кико и името, наслов со фонтот Unbounded, портокалов печат, Кико долу десно.

Тек на анимацијата (првата рамка е насловната слика на рилсот, па куката е видлива од почеток):
  0,0 s  кука (големи бели зборови) + Кико + логото
  0,3 s  светло поле преку клучниот збор / вториот дел од куката
  ~1 s   печат „Прво спореди.“ (удира, сè малку се затресува, Кико потскокнува)
  ~1,8 s „Спореди бесплатно на kikocredit.com“ + знаци на доверба
  до 4 s копчето пулсира и светка; видеото се повторува

Сè важно е меѓу y=300 и y=1530: над и под тоа е интерфејсот на Instagram/Facebook.

Употреба (од коренот на гранката social):
  python3 tools/make_reel.py --spec posts/kampanja-praznici.json --out posts/                     # сите (mp4 + jpg)
  python3 tools/make_reel.py --spec posts/kampanja-praznici.json --only reel-01 --out /tmp/p --stills  # рамки за преглед

Спецификација (JSON, список; другите полиња се за редот на објави и тука не се читаат):
  file      име на фајлот без наставка
  hook      редови на куката; „[збор]“ = клучен збор во светло поле, „+ред“ = втор дел
            (светло портокалов, влегува малку подоцна)
  kicker    (по избор) мал ред над куката
  footnote  (по избор) ситни редови под куката, на пр. од каде е бројката и со кој датум
  stamp     (по избор) редови на печатот; основно „Прво спореди.“
Сè што е тврдење мора да е точно, како знаците на доверба на сајтот (види CLAUDE.md на main).
Потребно: Pillow и ffmpeg.
"""
import argparse
import json
import math
import os
import subprocess
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageFilter

W, H, FPS, DUR = 1080, 1920, 30, 4.0
NAVY, NAVY2 = (0x1A, 0x3A, 0x5C), (0x12, 0x2A, 0x44)
INK, MUTED, ACC = (0x14, 0x26, 0x3A), (0x5C, 0x6B, 0x7E), (0x1E, 0x4A, 0x73)
ORANGE, GREEN = (0xD2, 0x62, 0x2A), (0x15, 0x80, 0x3D)
LIGHT = (0xFF, 0xC2, 0x7A)          # светла портокалова (accentLight) — само на тегет
WHITE = (255, 255, 255)
MX = 72                             # лева/десна маргина
TOP = 300                           # над ова е интерфејсот на Instagram/Facebook
SS = 2                              # надсемплирање за остри рабови при зголемување

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.environ.get('KIKO_TOOLS', HERE)
FD = os.path.join(TOOLS, 'fonts')
AS = os.path.join(TOOLS, 'assets')


def font(name, size, weight):
    f = ImageFont.truetype(os.path.join(FD, name), int(round(size)))
    try:
        f.set_variation_by_axes([weight])
    except Exception:
        pass
    return f


H1 = lambda s: font('Unbounded[wght].ttf', s, 700)
B = lambda s: font('Manrope[wght].ttf', s, 800)
M = lambda s: font('Manrope[wght].ttf', s, 600)


def asset(name, height):
    im = Image.open(os.path.join(AS, name)).convert('RGBA')
    return im.resize((max(1, round(im.width * height / im.height)), int(height)), Image.LANCZOS)


# ── движење ──────────────────────────────────────────────────────────────────
def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def prog(t, t0, d):
    return clamp((t - t0) / d)


def out_cubic(p):
    return 1 - (1 - p) ** 3


def out_back(p, s=1.9):
    p -= 1
    return 1 + (s + 1) * p ** 3 + s * p ** 2


def bump(p):
    """0 → 1 → 0 (пулс)."""
    return math.sin(math.pi * clamp(p))


def put(frame, layer, x, y, alpha=1.0):
    """Го става слојот на рамката (и кога делумно излегува надвор)."""
    if alpha <= 0.003:
        return
    x, y = int(round(x)), int(round(y))
    if alpha < 0.997:
        layer = layer.copy()
        layer.putalpha(layer.getchannel('A').point(lambda v: int(v * alpha)))
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(W, x + layer.width), min(H, y + layer.height)
    if x1 <= x0 or y1 <= y0:
        return
    if (x0, y0, x1, y1) != (x, y, x + layer.width, y + layer.height):
        layer = layer.crop((x0 - x, y0 - y, x1 - x, y1 - y))
    frame.alpha_composite(layer, (x0, y0))


def scaled(layer_ss, k):
    """Слој нацртан во SS× → големина k (1.0 = нормална)."""
    w = max(1, round(layer_ss.width * k / SS))
    h = max(1, round(layer_ss.height * k / SS))
    return layer_ss.resize((w, h), Image.LANCZOS)


# ── делови на сликата ────────────────────────────────────────────────────────
def background():
    img = Image.new('RGB', (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):
        t = y / H
        d.line([(0, y), (W, y)], fill=tuple(int(NAVY[i] + (NAVY2[i] - NAVY[i]) * t) for i in range(3)))
    return img.convert('RGBA')


def circle(radius, alpha):
    k = 2
    im = Image.new('RGBA', (radius * 2 * k, radius * 2 * k), (0, 0, 0, 0))
    ImageDraw.Draw(im).ellipse((0, 0, radius * 2 * k - 1, radius * 2 * k - 1), fill=(120, 170, 215, alpha))
    return im.resize((radius * 2, radius * 2), Image.LANCZOS)


def logo_chip():
    """Бела ознака: Кико + kikocredit.com + „споредба на кредити“ (маскотата секогаш на светло)."""
    m = asset('kiko.png', 116 * SS)
    wm = asset('wordmark.png', 52 * SS)
    f = M(27 * SS)
    w = (30 + 20 + 34) * SS + m.width + wm.width
    h = 144 * SS
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, w - 1, h - 1), radius=44 * SS, fill=WHITE + (255,))
    im.alpha_composite(m, (30 * SS, (h - m.height) // 2 + 2 * SS))
    x = 30 * SS + m.width + 20 * SS
    im.alpha_composite(wm, (x, 30 * SS))
    ImageDraw.Draw(im).text((x + 3 * SS, 88 * SS), 'споредба на кредити', font=f, fill=MUTED)
    return scaled(im, 1.0)


def check_icon(size):
    k = 4
    im = Image.new('RGBA', (size * k, size * k), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    s = size * k
    d.ellipse((0, 0, s - 1, s - 1), fill=GREEN + (255,))
    d.line([(s * .27, s * .53), (s * .44, s * .69), (s * .74, s * .34)], fill='white', width=int(s * .11), joint='curve')
    return im.resize((size, size), Image.LANCZOS)


def star(size, color):
    """Ѕвездичка со 4 краци (истата форма како на банерот на сајтот), нацртана во SS×."""
    k = 8
    s = size * k / 24
    curves = [((12, 0), (13, 8), (16, 11), (24, 12)), ((24, 12), (16, 13), (13, 16), (12, 24)),
              ((12, 24), (11, 16), (8, 13), (0, 12)), ((0, 12), (8, 11), (11, 8), (12, 0))]
    pts = []
    for p0, p1, p2, p3 in curves:
        for i in range(16):
            u = i / 16
            x = (1 - u) ** 3 * p0[0] + 3 * (1 - u) ** 2 * u * p1[0] + 3 * (1 - u) * u ** 2 * p2[0] + u ** 3 * p3[0]
            y = (1 - u) ** 3 * p0[1] + 3 * (1 - u) ** 2 * u * p1[1] + 3 * (1 - u) * u ** 2 * p2[1] + u ** 3 * p3[1]
            pts.append((x * s, y * s))
    im = Image.new('RGBA', (size * k, size * k), (0, 0, 0, 0))
    ImageDraw.Draw(im).polygon(pts, fill=color + (255,))
    return im.resize((size * SS, size * SS), Image.LANCZOS)


def parse_line(raw):
    """'+Ред' → втор дел; '[збор]' → маркер. Враќа (part, [(text, marked)])."""
    part = 1
    if raw.startswith('+'):
        part, raw = 2, raw[1:]
    segs, cur, i = [], '', 0
    while i < len(raw):
        ch = raw[i]
        if ch == '[':
            if cur:
                segs.append((cur, False))
            j = raw.index(']', i)
            segs.append((raw[i + 1:j], True))
            cur, i = '', j + 1
            continue
        cur += ch
        i += 1
    if cur:
        segs.append((cur, False))
    return part, segs


def plain(raw):
    return raw.lstrip('+').replace('[', '').replace(']', '')


class Hook:
    """Куката: редови со Unbounded, автоматска големина, по еден слој за секој ред."""

    def __init__(self, lines, top, max_h, max_size=132):
        self.lines = [parse_line(l) for l in lines]
        texts = [plain(l) for l in lines]
        size = max_size
        while size > 70:
            f = H1(size)
            lh = round(size * 1.2)
            pad = 0.34 * size if any(m for _, segs in self.lines for _, m in segs) else 0
            if max(f.getlength(t) for t in texts) + pad <= W - 2 * MX and lh * len(texts) <= max_h:
                break
            size -= 2
        self.size, self.lh, self.top = size, round(size * 1.2), top
        self.bottom = top + self.lh * len(texts)
        f = H1(size * SS)
        asc, desc = f.getmetrics()
        self.layers, self.marks, self.mark_text = [], [], []
        px, py = round(.17 * size * SS), round(.11 * size * SS)
        for part, segs in self.lines:
            w = sum(math.ceil(f.getlength(t)) for t, _ in segs) + 4 * px
            im = Image.new('RGBA', (w, asc + desc + 2 * py), (0, 0, 0, 0))
            d = ImageDraw.Draw(im)
            x = 2 * px
            mark, mtext = None, None
            for t, marked in segs:
                if marked:
                    l, tp, r, b = f.getbbox(t)
                    mark = (x + l - px, py + tp - py, x + r + px, py + b + py)
                    mtext = (x, py, t)
                d.text((x, py), t, font=f, fill=(LIGHT if part == 2 else WHITE) + (255,))
                x += f.getlength(t)
            self.layers.append((part, im, 2 * px // SS, py // SS))
            self.marks.append(mark)
            self.mark_text.append(mtext)
        self.final = [scaled(im, 1.0) for _, im, _, _ in self.layers]
        self.mark_layers = [self._marker(i) for i in range(len(self.layers))]

    def _marker(self, i):
        """Светло-портокалово поле со темен текст за клучниот збор во ред i (слој во SS×) или None."""
        mk = self.marks[i]
        if not mk:
            return None
        _, im, _, _ = self.layers[i]
        lay = Image.new('RGBA', im.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(lay)
        d.rounded_rectangle(mk, radius=round(.2 * self.size * SS), fill=LIGHT + (255,))
        tx, ty, t = self.mark_text[i]
        d.text((tx, ty), t, font=H1(self.size * SS), fill=INK + (255,))
        return lay


def stamp(lines, size=None, max_w=760):
    """Портокалов печат со бел текст (еден или два реда), нацртан во SS×."""
    if size is None:
        size = 80
        while size > 44 and max(H1(size).getlength(l) for l in lines) > max_w - 88:
            size -= 2
    f = H1(size * SS)
    asc, desc = f.getmetrics()
    lh = round(size * 1.22 * SS)
    tw = max(f.getlength(l) for l in lines)
    px, py = 44 * SS, 26 * SS
    w, h = math.ceil(tw) + 2 * px, lh * len(lines) + 2 * py - round(.1 * size * SS)
    m = 30 * SS                                    # простор за сенката
    im = Image.new('RGBA', (w + 2 * m, h + 2 * m), (0, 0, 0, 0))
    sh = Image.new('RGBA', im.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((m, m + 10 * SS, m + w, m + h + 10 * SS), radius=30 * SS, fill=(6, 16, 30, 120))
    im.alpha_composite(sh.filter(ImageFilter.GaussianBlur(10 * SS)))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((m, m, m + w, m + h), radius=30 * SS, fill=ORANGE + (255,))
    y = m + py - round(.16 * size * SS)
    for l in lines:
        d.text((m + px, y), l, font=f, fill=WHITE + (255,))
        y += lh
    return im, m // SS


def text_layer(text, f, fill):
    l, t, r, b = f.getbbox(text)
    asc, desc = f.getmetrics()
    im = Image.new('RGBA', (r + 8, asc + desc + 8), (0, 0, 0, 0))
    ImageDraw.Draw(im).text((0, 4), text, font=f, fill=fill)
    return im


def pill():
    """Бело копче со името kikocredit.com (SS×)."""
    wm = asset('wordmark.png', 50 * SS)
    px = 40 * SS
    w, h = wm.width + 2 * px, 110 * SS
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(im).rounded_rectangle((0, 0, w - 1, h - 1), radius=h // 2, fill=WHITE + (255,))
    im.alpha_composite(wm, (px, (h - wm.height) // 2 - 1 * SS))
    return im


def shine(layer, p):
    """Светол коси сјај што поминува преку копчето (p од 0 до 1)."""
    w, h = layer.size
    band = Image.new('L', (w, h), 0)
    d = ImageDraw.Draw(band)
    bw = int(w * .22)
    cx = int(-bw + (w + 2 * bw) * p)
    for i in range(bw):
        a = int(150 * math.sin(math.pi * i / bw))
        x = cx - bw // 2 + i
        d.line([(x + h * .35, 0), (x - h * .35, h)], fill=a, width=2)
    glow = Image.new('RGBA', (w, h), (255, 226, 190, 0))
    glow.putalpha(ImageChops.multiply(band, layer.getchannel('A')))
    out = layer.copy()
    out.alpha_composite(glow)
    return out


# ── една сцена ───────────────────────────────────────────────────────────────
class Reel:
    def __init__(self, spec):
        self.spec = spec
        self.bg = background()
        self.c1, self.c2 = circle(430, 22), circle(560, 17)
        self.chip = logo_chip()
        foot = spec.get('footnote') or []
        stamp_lines = spec.get('stamp', ['Прво спореди.'])
        st_im, self.st_m = stamp(stamp_lines)
        st_h = st_im.height // SS - 2 * self.st_m
        foot_h = 44 * len(foot) + (14 if foot else 0)
        zone_bottom = 1130
        hook_top = TOP + 144 + 50
        self.kicker = None
        if spec.get('kicker'):
            self.kicker = text_layer(spec['kicker'], B(52), WHITE + (255,))
            self.kicker_y = hook_top - 6
            hook_top += 78
        self.hook = Hook(spec['hook'], hook_top, zone_bottom - hook_top - 36 - st_h - foot_h)
        self.foot = [text_layer(l, M(31), (255, 255, 255, 205)) for l in foot]
        self.foot_y = self.hook.bottom + 10
        self.stamp_im = st_im
        self.stamp_xy = (MX, self.hook.bottom + foot_h + 36)
        self.stamp_final = scaled(st_im.rotate(2.2, resample=Image.BICUBIC, expand=True), 1.0)
        self.has2 = any(p == 2 for p, *_ in self.hook.layers)
        self.t_stamp = 1.15 if self.has2 else 0.9
        self.t_cta = self.t_stamp + 0.8
        # долу: „Спореди бесплатно на“ + копче + знаци на доверба; Кико десно
        st_bottom = self.stamp_xy[1] + st_h + 14
        s_top = max(1078, st_bottom + 12)
        self.sticker = asset('kiko-sticker.png', min(444, 1524 - s_top))
        self.sticker_xy = (956 - self.sticker.width, 1524 - self.sticker.height)
        self.cta_line = text_layer(spec.get('cta', 'Спореди бесплатно на'), B(41), LIGHT + (255,))
        self.pill = pill()
        self.pill1 = scaled(self.pill, 1.0)
        self.ck = check_icon(44)
        self.trust = [text_layer(t, B(38), WHITE + (255,)) for t in spec.get('trust', ['Без лични податоци', 'Независна споредба'])]
        self.stars = [(star(s, c), x, y, ph) for s, c, x, y, ph in [
            (46, LIGHT, 972, 468, 0.0), (30, WHITE, 48, 1158, 0.9), (26, WHITE, 1030, 1052, 0.45), (30, LIGHT, 1022, 262, 1.3)]]

    def frame(self, t):
        fr = self.bg.copy()
        # бавно движење на круговите во позадината
        put(fr, self.c1, 640 + 26 * math.sin(t * 1.1), 120 + 20 * math.cos(t * 0.9))
        put(fr, self.c2, -330 + 22 * math.cos(t * 0.8), 1230 + 26 * math.sin(t * 1.0))
        # затресување кога удира печатот
        ps = prog(t, self.t_stamp + 0.2, 0.28)
        shake = 0 if ps <= 0 or ps >= 1 else (1 - ps) * 9 * math.sin(ps * math.pi * 5)
        sx, sy = shake, -shake * 0.6
        put(fr, self.chip, MX + sx, TOP + sy)
        if self.kicker is not None:
            put(fr, self.kicker, MX + 2 + sx, self.kicker_y + sy)
        # кука
        hk = self.hook
        k0 = 1.06 - 0.06 * out_cubic(prog(t, 0.0, 0.38))
        cx, cy = W / 2, (hk.top + hk.bottom) / 2
        n2 = 0
        for i, (part, im, ox, oy) in enumerate(hk.layers):
            x, y = MX - ox, hk.top + i * hk.lh - oy
            if part == 1:
                lx, ly = cx + (x - cx) * k0 + sx, cy + (y - cy) * k0 + sy
                put(fr, hk.final[i] if k0 < 1.0005 else scaled(im, k0), lx, ly)
                mk = hk.mark_layers[i]
                if mk is not None:
                    p = out_cubic(prog(t, 0.3, 0.36))
                    if p > 0:
                        x0, _, x1, _ = hk.marks[i]
                        cut = mk.crop((0, 0, int(x0 + (x1 - x0) * p), mk.height))
                        put(fr, scaled(cut, k0), lx, ly)
            else:
                t0 = 0.5 + 0.13 * n2
                n2 += 1
                p = prog(t, t0, 0.34)
                if p > 0:
                    k = 0.55 + 0.45 * out_back(p)
                    lay = hk.final[i] if p >= 1 else scaled(im, k)
                    put(fr, lay, x + sx, y + sy + (im.height / SS - lay.height) / 2, alpha=clamp(p * 4))
        for j, fl in enumerate(self.foot):
            put(fr, fl, MX + 2, self.foot_y + 44 * j, alpha=out_cubic(prog(t, 0.35, 0.4)))
        # печат
        p = prog(t, self.t_stamp, 0.34)
        if p > 0:
            if p < 1:
                k = 1.75 - 0.75 * out_back(p, 1.4)
                ang = 2.2 + 7 * (1 - out_cubic(p))
                lay = scaled(self.stamp_im.rotate(ang, resample=Image.BICUBIC, expand=True), k)
            else:
                lay = self.stamp_final
            cx = self.stamp_xy[0] - self.st_m + self.stamp_final.width / 2
            cy = self.stamp_xy[1] - self.st_m + self.stamp_final.height / 2
            put(fr, lay, cx - lay.width / 2, cy - lay.height / 2, alpha=clamp(p * 5))
        # Кико: мирно се ниша; потскокнува кога удира печатот
        hop = bump(prog(t, self.t_stamp + 0.22, 0.4)) * 46
        bob = 7 * math.sin(2 * math.pi * t / 2.0)
        st = self.sticker.rotate(1.6 * math.sin(2 * math.pi * t / 2.0 + 0.6) - 3.2 * bump(prog(t, self.t_stamp + 0.22, 0.4)),
                                 resample=Image.BICUBIC, expand=True)
        put(fr, st, self.sticker_xy[0] - (st.width - self.sticker.width) / 2,
            self.sticker_xy[1] - (st.height - self.sticker.height) / 2 + bob - hop)
        # повик
        tc = self.t_cta
        a = out_cubic(prog(t, tc, 0.3))
        put(fr, self.cta_line, MX + 2 - 24 * (1 - a), 1196, alpha=a)
        p = prog(t, tc + 0.1, 0.42)
        if p > 0:
            pulse = 0.065 * bump(prog(t, tc + 0.95, 0.42)) + 0.045 * bump(prog(t, tc + 1.55, 0.36))
            lay_ss = self.pill
            ps2 = prog(t, tc + 0.9, 0.55)
            if 0 < ps2 < 1:
                lay_ss = shine(self.pill, ps2)
            lay = self.pill1 if (pulse < 0.001 and lay_ss is self.pill) else scaled(lay_ss, 1 + pulse)
            x = MX - (1 - out_back(p, 1.1)) * 640
            put(fr, lay, x - (lay.width - self.pill1.width) / 2, 1262 - (lay.height - self.pill1.height) / 2)
        for j, tl in enumerate(self.trust):
            a = out_cubic(prog(t, tc + 0.42 + 0.16 * j, 0.3))
            y = 1400 + 58 * j
            put(fr, self.ck, MX + 2 - 18 * (1 - a), y + 4, alpha=a)
            put(fr, tl, MX + 62 - 18 * (1 - a), y - 4, alpha=a)
        # ѕвездички
        for im, x, y, ph in self.stars:
            w = 0.5 - 0.5 * math.cos(2 * math.pi * (t / 1.6 + ph))
            lay = scaled(im, 0.45 + 0.55 * w)
            put(fr, lay, x - lay.width / 2, y - lay.height / 2, alpha=0.18 + 0.82 * w)
        return fr.convert('RGB')


def render(spec, out_dir, stills=False):
    r = Reel(spec)
    name = spec['file']
    os.makedirs(out_dir, exist_ok=True)
    if stills:
        for t in spec.get('stills', [0.0, 0.62, 1.4, 3.95]):
            p = os.path.join(out_dir, f'{name}-t{t:.2f}.jpg')
            r.frame(t).save(p, quality=92)
            print('still', p)
        return
    n = int(DUR * FPS)
    tmp = os.path.join(out_dir, name + '.tmp.mp4')
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
           '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
           '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p',
           '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high', '-g', str(FPS), '-keyint_min', str(FPS),
           '-sc_threshold', '0', '-flags', '+cgop', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
           '-c:a', 'aac', '-b:a', '96k', '-t', f'{DUR}', '-movflags', '+faststart', tmp]
    ff = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for i in range(n):
        ff.stdin.write(r.frame(i / FPS).tobytes())
    ff.stdin.close()
    if ff.wait() != 0:
        raise SystemExit('ffmpeg не успеа')
    final = os.path.join(out_dir, name + '.mp4')
    os.replace(tmp, final)
    r.frame(DUR - 1 / FPS).save(os.path.join(out_dir, name + '.jpg'), quality=90, optimize=True)
    print('saved', final)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--spec', required=True, help='JSON со список рилс')
    ap.add_argument('--only', default='', help='дел од името на фајлот (на пр. 01)')
    ap.add_argument('--out', required=True)
    ap.add_argument('--stills', action='store_true', help='само неколку рамки за преглед')
    a = ap.parse_args()
    for s in json.load(open(a.spec, encoding='utf-8')):
        if a.only and a.only not in s['file']:
            continue
        render(s, a.out, a.stills)
