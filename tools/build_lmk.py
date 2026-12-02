#!/usr/bin/env python3
"""Орієнтири України для роботи БЕЗ мережі (1.1.59, прохання власника: «закачай базу кафе й магазинів в офлайн, якомога більше
орієнтирів») — магазини, кафе, аптеки, пошта, церкви, СТО з усього вивантаження OpenStreetMap, компактними «пачками».

Навіщо. База піт-стопів (stops.json у самому застосунку) має лише кафе біля трас і не має магазинів; на офлайн-карті
(Protomaps до масштабу 14) магазинів майже не видно. А людині, яка шукає себе на карті без GPS, найпростіше прив'язатися
до вивіски: «АТБ», «Аптека Доброго дня», «Нова Пошта №12», церква з банями. Тож усі такі місця України — окремими пачками,
які застосунок кладе в телефон сам (як номери будинків) і показує в «Знайдіть себе на карті» та в списку «Орієнтир».

Вхід — GeoJSON-рядки від osmium (робочий процес «Номери будинків», той самий файл України):
  osmium tags-filter ukraine.osm.pbf nwr/shop=... nwr/amenity=... -o lmk.osm.pbf
  osmium export lmk.osm.pbf -f geojsonseq -x print_record_separator=false -o lmk.geojsonseq
  python3 tools/build_lmk.py lmk.geojsonseq out_dir [YYYYMMDD]

Вихід (out_dir/lmk/v1/):
  index.json     {"v":1,"date":"YYYYMMDD","pz":8,"total":N,"bytes":B,"kinds":{"S":n,...},"packs":{"X_Y":[місць, байтів gz], ...}}
  X_Y.json.gz    пачка — квадрат масштабу 8 (≈100×100 км): {"v":1,"r":[[широта×1e5, довгота×1e5, вид, назва], ...]}
Види: S — магазин (супермаркет, продукти, ТЦ, будівельний), E — кафе, ресторан, фастфуд, A — аптека, P — пошта,
C — церква, R — СТО, шиномонтаж, мийка. Той самий розбір — у web/js/lmk.js; перевірка — tests/fixtures/lmk.
"""
import gzip, json, math, os, re, sys, datetime
from collections import defaultdict

PZ = 8
BOX = (22.0, 44.0, 40.5, 52.5)             # захід, південь, схід, північ — усе поза межами відкидаємо
NEAR = 40                                  # той самий вид і назва ближче 40 м — одне місце (вузол і контур будинку, дві частини ТЦ)
MAX_NAME = 40
SHOP = {'supermarket', 'convenience', 'general', 'mall', 'department_store', 'variety_store', 'doityourself', 'wholesale'}
CAR = {'car_repair', 'tyres'}
EAT = {'restaurant', 'cafe', 'fast_food', 'food_court'}
# без назви з дороги впізнається лише те, що має однакову вивіску: аптека, пошта, церква, СТО — тоді підпис за видом
NONAME = {'A': 'Аптека', 'P': 'Пошта', 'C': 'Церква', 'R': 'СТО'}
SP = re.compile(r'\s+')


def kind(p):
    s, a = p.get('shop'), p.get('amenity')
    if s in SHOP:
        return 'S'
    if s in CAR or a == 'car_wash':
        return 'R'
    if a in EAT:
        return 'E'
    if a == 'pharmacy':
        return 'A'
    if a == 'post_office':
        return 'P'
    if a == 'place_of_worship':
        return 'C'
    return None


def name_of(p, k):
    for key in ('name:uk', 'name', 'brand:uk', 'brand', 'operator'):
        v = p.get(key)
        if isinstance(v, str):
            v = SP.sub(' ', v).strip().strip(',;')
            if v:
                return v if len(v) <= MAX_NAME else v[:MAX_NAME - 1] + '…'
    return NONAME.get(k)


def center(geom):
    """Одна точка для об'єкта: сама точка, або середина контуру будинку."""
    t, c = geom.get('type'), geom.get('coordinates')
    if t == 'Point':
        return c[0], c[1]
    if t == 'Polygon':
        ring = c[0]
    elif t == 'MultiPolygon':
        ring = max((p[0] for p in c), key=len)
    elif t == 'LineString':
        ring = c
    else:
        return None
    pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    if not pts:
        return None
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2


def pack_of(lon, lat):
    n = 1 << PZ
    r = math.radians(lat)
    return int((lon + 180.0) / 360.0 * n), int((1.0 - math.log(math.tan(r) + 1.0 / math.cos(r)) / math.pi) / 2.0 * n)


def read(path):
    packs, stat = defaultdict(list), defaultdict(int)
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip().lstrip('\x1e')
            if not line:
                continue
            try:
                ft = json.loads(line)
            except ValueError:
                stat['bad'] += 1
                continue
            p = ft.get('properties') or {}
            k = kind(p)
            if not k:
                stat['other'] += 1
                continue
            nm = name_of(p, k)
            if not nm:
                stat['noname'] += 1
                continue
            c = center(ft.get('geometry') or {})
            if not c:
                stat['nogeom'] += 1
                continue
            lon, lat = c
            if not (BOX[0] <= lon <= BOX[2] and BOX[1] <= lat <= BOX[3]):
                stat['out'] += 1
                continue
            packs[pack_of(lon, lat)].append([round(lat * 1e5), round(lon * 1e5), k, nm])
    return packs, stat


def dedup(rows):
    """Те саме місце двічі (вузол із назвою всередині контуру з тією ж назвою) — одне."""
    out, seen = [], defaultdict(list)
    for r in sorted(rows, key=lambda r: (r[2], r[3], r[0], r[1])):
        key = (r[2], r[3].lower())
        kx = 1.11 * math.cos(math.radians(r[0] / 1e5))         # 1e-5 градуса ≈ 1,11 м по широті
        if any(math.hypot((r[0] - q[0]) * 1.11, (r[1] - q[1]) * kx) < NEAR for q in seen[key]):
            continue
        seen[key].append(r)
        out.append(r)
    out.sort(key=lambda r: (r[0], r[1]))
    return out


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    src, out = sys.argv[1], sys.argv[2]
    date = sys.argv[3] if len(sys.argv) > 3 else datetime.date.today().strftime('%Y%m%d')
    packs, stat = read(src)
    d = os.path.join(out, 'lmk', 'v1')
    os.makedirs(d, exist_ok=True)
    index = {'v': 1, 'date': date, 'pz': PZ, 'total': 0, 'bytes': 0, 'kinds': defaultdict(int), 'packs': {}}
    for (x, y), rows in sorted(packs.items()):
        rows = dedup(rows)
        if not rows:
            continue
        raw = json.dumps({'v': 1, 'r': rows}, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        gz = gzip.compress(raw, 9, mtime=0)
        with open(os.path.join(d, '%d_%d.json.gz' % (x, y)), 'wb') as f:
            f.write(gz)
        index['packs']['%d_%d' % (x, y)] = [len(rows), len(gz)]
        index['total'] += len(rows)
        index['bytes'] += len(gz)
        for r in rows:
            index['kinds'][r[2]] += 1
    index['kinds'] = dict(sorted(index['kinds'].items()))
    with open(os.path.join(d, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, separators=(',', ':'))
    print('орієнтирів:', index['total'], 'пачок:', len(index['packs']), 'байтів gz:', index['bytes'], 'за видами:', index['kinds'],
          'відкинуто:', dict(stat), file=sys.stderr)


if __name__ == '__main__':
    main()
