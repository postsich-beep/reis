#!/usr/bin/env python3
# Порівняння двох тек знімків вигляду (прохід «look» у tests/e2e.mjs): попіксельно і за обчисленими стилями.
#   LOOK=1 ONLY=look node tests/e2e.mjs --shots до      (на старому дереві)
#   LOOK=1 ONLY=look node tests/e2e.mjs --shots після   (на новому)
#   python3 tools/look_diff.py до після [тека-звіту] [до-2]
# до-2 — другий прогін старого дерева: пікселі, що різняться вже між «до» і «до-2» (карта рухається за часом стенда — стрілка,
# лінія рейсу, мітки на карті), не рахуються як зміна (маска з полем 8 px).
# Для кожного стану: скільки пікселів інші, де саме (прямокутники в CSS-пікселях), і які властивості яких елементів
# змінились (font-size 12.5px → 13px …). У теці звіту — картинки «до | після | різниця» для станів, де щось інше.
# Потрібні Pillow і numpy.
import json, os, re, sys
from collections import defaultdict
import numpy as np
from PIL import Image

A, B = sys.argv[1], sys.argv[2]
OUT = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != '-' else None
NOISE = sys.argv[4] if len(sys.argv) > 4 else None
if OUT: os.makedirs(OUT, exist_ok=True)
DPR = {'tab': 1}                      # решта екранів знімаються з щільністю 2


def short(path):
    seg = path.split('>')
    ids = [s for s in seg if '#' in s]
    tail = seg[-1].split(':')[0]
    return (ids[-1].split(':')[0] + ' … ' if ids else '') + tail


def clusters(mask, cell):
    h, w = mask.shape
    gh, gw = (h + cell - 1) // cell, (w + cell - 1) // cell
    g = np.zeros((gh, gw), bool)
    ys, xs = np.nonzero(mask)
    g[ys // cell, xs // cell] = True
    seen = np.zeros_like(g)
    out = []
    for y in range(gh):
        for x in range(gw):
            if g[y, x] and not seen[y, x]:
                st = [(y, x)]; seen[y, x] = True; y0 = y1 = y; x0 = x1 = x
                while st:
                    cy, cx = st.pop()
                    y0, y1, x0, x1 = min(y0, cy), max(y1, cy), min(x0, cx), max(x1, cx)
                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            ny, nx = cy + dy, cx + dx
                            if 0 <= ny < gh and 0 <= nx < gw and g[ny, nx] and not seen[ny, nx]:
                                seen[ny, nx] = True; st.append((ny, nx))
                out.append((x0 * cell, y0 * cell, (x1 + 1) * cell, (y1 + 1) * cell))
    return out


lines = []
total_px = 0
for name in sorted(f for f in os.listdir(A) if f.endswith('.png')):
    if not os.path.exists(os.path.join(B, name)):
        lines.append(f'## {name}: немає в «після»'); continue
    st = name[:-4]; dpr = DPR.get(st.split('-')[0], 2)
    a = np.asarray(Image.open(os.path.join(A, name)).convert('RGB')).astype(int)
    b = np.asarray(Image.open(os.path.join(B, name)).convert('RGB')).astype(int)
    if a.shape != b.shape:
        lines.append(f'## {st}: інший розмір знімка {a.shape} / {b.shape}'); continue
    d = np.abs(a - b).max(axis=2)
    if NOISE and os.path.exists(os.path.join(NOISE, name)):
        c = np.asarray(Image.open(os.path.join(NOISE, name)).convert('RGB')).astype(int)
        nz = np.abs(a - c).max(axis=2) > 0
        if nz.any():                                   # поле 8 px навколо «шуму»
            k = 8 * dpr; ys, xs = np.nonzero(nz); m = np.zeros_like(nz)
            for y, x in zip(ys[::7], xs[::7]): m[max(0, y - k):y + k, max(0, x - k):x + k] = True
            d = np.where(m, 0, d)
    n = int((d > 0).sum()); n24 = int((d > 24).sum())
    total_px += n
    head = f'## {st}: ' + ('однаково до пікселя' if n == 0 else f'інших пікселів {n} ({n / d.size * 100:.2f} %), помітно (Δ>24) {n24}, найбільша Δ {int(d.max())}')
    lines.append(head)
    if n:
        cl = clusters(d > 0, 8 * dpr)
        cl.sort(key=lambda r: -(r[2] - r[0]) * (r[3] - r[1]))
        lines.append('   де (CSS px, x×y ширина×висота): ' + '; '.join(f'{r[0] // dpr}×{r[1] // dpr} {(r[2] - r[0]) // dpr}×{(r[3] - r[1]) // dpr}' for r in cl[:12]) + (f' … ще {len(cl) - 12}' if len(cl) > 12 else ''))
        if OUT:
            base = (a.mean(axis=2) * 0.35 + 165).clip(0, 255)
            heat = np.stack([base, base, base], axis=2)
            m = d > 0
            heat[m] = [230, 30, 40]
            img = np.concatenate([a, np.full((a.shape[0], 6, 3), 255), b, np.full((a.shape[0], 6, 3), 255), heat], axis=1).astype('uint8')
            Image.fromarray(img).save(os.path.join(OUT, st + '.diff.png'))
    # обчислені стилі
    ja, jb = os.path.join(A, st + '.css.json'), os.path.join(B, st + '.css.json')
    if os.path.exists(ja) and os.path.exists(jb):
        ca, cb = json.load(open(ja)), json.load(open(jb))
        agg = defaultdict(list)
        norm = lambda v: re.sub(r'http://127\.0\.0\.1:\d+', '', v) if isinstance(v, str) else v
        for k in ca.keys() & cb.keys():
            onmap = 'div#map' in k                     # мітки на карті їздять за камерою — їхні зсуви не від стилів
            for p, v in ca[k].items():
                w = cb[k].get(p)
                if onmap and p in ('transform', '_box'): continue
                if norm(w) != norm(v): agg[(p, v, w)].append(short(k))
        only_a, only_b = sorted(ca.keys() - cb.keys()), sorted(cb.keys() - ca.keys())
        layout = {p for p in ('_box',)}
        rows = sorted(agg.items(), key=lambda kv: (kv[0][0] in layout, -len(kv[1])))
        for (p, v, w), els in rows:
            if p == '_box': continue
            u = sorted(set(els))
            lines.append(f'   {p}: {v} → {w}  ×{len(els)}  ({", ".join(u[:4])}{" …" if len(u) > 4 else ""})')
        nb = sum(len(e) for (p, _, _), e in agg.items() if p == '_box')
        if nb: lines.append(f'   рамок елементів зсунулось/змінилось: {nb}')
        if only_a or only_b: lines.append(f'   елементів лише «до»: {len(only_a)}, лише «після»: {len(only_b)}')
print('\n'.join(lines))
print(f'\nУсього інших пікселів: {total_px}')
if OUT: open(os.path.join(OUT, 'report.txt'), 'w').write('\n'.join(lines) + '\n')
