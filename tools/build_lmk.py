#!/usr/bin/env python3
"""Орієнтири України для роботи БЕЗ мережі (1.1.59, прохання власника: «закачай базу кафе й магазинів в офлайн, якомога більше
орієнтирів») — магазини, кафе, аптеки, пошта, церкви, СТО з усього вивантаження OpenStreetMap, компактними «пачками».
(1.1.60) Друга версія пачок — v2: 18 груп замість 6 видів (зупинки з назвами, станції й переїзди, вежі, елеватори, школи,
сільради, пам'ятники, кладовища, кілометрові стовпи, знаки населених пунктів, хутори й мікрорайони…), двійковий формат і
«масштаб показу» кожної точки, щоб карта не ставала суцільною плямою. Пачки v1 збираються й далі — для телефонів на 1.1.59.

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

Вихід v2 (out_dir/lmk/v2/):
  index.json     {"v":2,"date":…,"pz":8,"total":N,"bytes":B,"kinds":[[група, підвид, підпис без назви, базовий масштаб], …],
                  "groups":{"S":n,…},"packs":{"X_Y":[місць, байтів gz], …}}
  X_Y.bin.gz     пачка — квадрат масштабу 8, усередині 64×64 квадрати масштабу 14; до gzip, усе little-endian:
    'RLM2' · u32 N точок · u16 C квадратів · 6 × u32 — довжини розділів
    idx   C разів: u8 tx, u8 ty (0..63), varint — скільки точок у квадраті (квадрати за зростанням ty, tx)
    xy    N × 2 байти: x і y в квадраті, 0..255 (≈ 6–10 м)
    kind  N × varint — номер виду з index.json
    rank  N × u8 — масштаб показу mz (11..17): з якого масштабу карти точку видно
    name  N × varint(zigzag) — різниця номера назви з попередньою точкою
    dict  назви через '\n' у порядку першої появи; '' — без назви (підпис — за видом)
Групи: S магазин, E їжа, A аптека, P пошта, C церква й хрест, R авто, B зупинка, T залізниця, M високе (вежі, труби, елеватори),
G установа, U навчання, H медицина, L нічліг і цікаве, N пам'ять, K кладовище, D дорога (км-стовп, знак, розв'язка),
Q місце (хутір, мікрорайон), O інше з вивіскою. Не беремо: військове, пункти пропуску, поліцію, енергетику.
"""
import gzip, json, math, os, re, struct, sys, datetime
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


def build1(src, out, date):
    """Пачки v1 (JSON) — як у 1.1.59."""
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
    print('v1: орієнтирів:', index['total'], 'пачок:', len(index['packs']), 'байтів gz:', index['bytes'], 'за видами:', index['kinds'],
          'відкинуто:', dict(stat), file=sys.stderr)


# ---------------------------------------------------------------- v2 ----------------------------------------------------------------
# Види v2: (група, підвид, підпис без назви або None — «без назви не беремо», базовий масштаб показу). Порядок — номер виду в пачці.
KINDS2 = [
    # магазин і кафе без назви в OpenStreetMap — теж орієнтир («Магазин» у селі бачить кожен); інші крамниці без назви — ні
    ('S', 'super', 'Супермаркет', 12), ('S', 'shop', 'Магазин', 14), ('S', 'other', None, 15),
    ('E', 'eat', 'Кафе', 14),
    ('A', 'pharmacy', 'Аптека', 13), ('P', 'post', 'Пошта', 13), ('P', 'locker', 'Поштомат', 15),
    ('C', 'church', 'Церква', 12), ('C', 'cross', 'Хрест', 14),
    ('R', 'repair', 'СТО', 14), ('R', 'tyres', 'Шиномонтаж', 14), ('R', 'wash', 'Мийка', 14), ('R', 'parts', None, 15),
    ('B', 'stop', 'Зупинка', 14), ('B', 'station', 'Автостанція', 12),
    ('T', 'rail', 'Станція', 11), ('T', 'crossing', 'Переїзд', 12),
    ('M', 'tower', 'Вежа', 12), ('M', 'water', 'Водонапірна вежа', 12), ('M', 'chimney', 'Труба', 12), ('M', 'silo', 'Елеватор', 12),
    ('M', 'tank', 'Резервуар', 13), ('M', 'windmill', 'Вітряк', 12),
    ('G', 'townhall', 'Сільрада', 13), ('G', 'fire', 'Пожежна частина', 13), ('G', 'bank', 'Банк', 14), ('G', 'market', 'Ринок', 13),
    ('G', 'culture', 'Будинок культури', 13), ('G', 'library', 'Бібліотека', 14),
    ('U', 'school', 'Школа', 13), ('U', 'kinder', 'Дитсадок', 14), ('U', 'college', None, 13),
    ('H', 'hospital', 'Лікарня', 13), ('H', 'clinic', 'Амбулаторія', 14),
    ('L', 'hotel', None, 13), ('L', 'sight', None, 13),
    ('N', 'memorial', "Пам'ятник", 13), ('N', 'ruins', None, 13), ('N', 'vehicle', 'Техніка на постаменті', 13),
    ('K', 'cemetery', 'Кладовище', 12),
    ('D', 'km', None, 13), ('D', 'sign', None, 12), ('D', 'junction', None, 12),
    ('Q', 'place', None, 12),
    ('O', 'works', None, 14), ('O', 'stadium', 'Стадіон', 13), ('O', 'office', None, 15),
]
KID = {(g, sub): i for i, (g, sub, _, _) in enumerate(KINDS2)}
BIG_SHOP = {'supermarket', 'mall', 'department_store', 'wholesale'}
MID_SHOP = {'convenience', 'general', 'doityourself', 'hardware', 'variety_store'}
EAT2 = {'restaurant', 'cafe', 'fast_food', 'food_court', 'bar', 'pub'}
TALL = {'tower': 'tower', 'mast': 'tower', 'communications_tower': 'tower', 'water_tower': 'water', 'chimney': 'chimney', 'silo': 'silo',
        'storage_tank': 'tank', 'windmill': 'windmill'}
MAX_NAME2 = 48
ZMIN, ZMAX, CELL_PX, PER_CELL = 11, 16, 64, 2          # ранг: у клітинці 64 px на кожному масштабі лишаються дві найкращі точки


def kind2(p):
    """Вид v2 за тегами OSM: (група, підвид) або None. Військове, пункти пропуску, поліцію й енергетику не беремо."""
    if 'military' in p or p.get('landuse') == 'military' or p.get('barrier') == 'border_control' or 'power' in p:
        return None
    a, s, h, m = p.get('amenity'), p.get('shop'), p.get('highway'), p.get('man_made')
    if s:
        if s in ('car_repair',):
            return 'R', 'repair'
        if s == 'tyres':
            return 'R', 'tyres'
        if s == 'car_parts':
            return 'R', 'parts'
        if s in ('vacant', 'no', 'yes'):
            return None
        return ('S', 'super') if s in BIG_SHOP else ('S', 'shop') if s in MID_SHOP else ('S', 'other')
    if a in EAT2:
        return 'E', 'eat'
    if a == 'pharmacy':
        return 'A', 'pharmacy'
    if a == 'post_office':
        return 'P', 'post'
    if a == 'parcel_locker':
        return 'P', 'locker'
    if a in ('place_of_worship', 'monastery'):
        return 'C', 'church'
    if m == 'cross' or p.get('historic') in ('wayside_cross', 'wayside_shrine'):
        return 'C', 'cross'
    if a == 'car_wash':
        return 'R', 'wash'
    if a == 'vehicle_inspection':
        return 'R', 'repair'
    if a == 'bus_station':
        return 'B', 'station'
    if h == 'bus_stop' or (p.get('public_transport') == 'platform' and p.get('bus') != 'no' and not p.get('railway')):
        return 'B', 'stop'
    if p.get('railway') in ('station', 'halt') or (p.get('public_transport') == 'station' and p.get('train') == 'yes'):
        return 'T', 'rail'
    if p.get('railway') == 'level_crossing':
        return 'T', 'crossing'
    if m in TALL:
        return 'M', TALL[m]
    if a == 'townhall':
        return 'G', 'townhall'
    if a == 'fire_station':
        return 'G', 'fire'
    if a == 'bank':
        return 'G', 'bank'
    if a == 'marketplace':
        return 'G', 'market'
    if a in ('community_centre', 'theatre', 'cinema'):
        return 'G', 'culture'
    if a == 'library':
        return 'G', 'library'
    if a == 'school':
        return 'U', 'school'
    if a == 'kindergarten':
        return 'U', 'kinder'
    if a in ('college', 'university'):
        return 'U', 'college'
    if a == 'hospital':
        return 'H', 'hospital'
    if a in ('clinic', 'doctors'):
        return 'H', 'clinic'
    t = p.get('tourism')
    if t in ('hotel', 'motel', 'guest_house', 'hostel'):
        return 'L', 'hotel'
    if t in ('attraction', 'museum', 'viewpoint'):
        return 'L', 'sight'
    hi = p.get('historic')
    if hi in ('memorial', 'monument'):
        return None if p.get('memorial') in ('plaque', 'stolperstein') else ('N', 'memorial')
    if hi in ('castle', 'ruins'):
        return 'N', 'ruins'
    if hi in ('tank', 'aircraft', 'cannon'):
        return 'N', 'vehicle'
    if p.get('landuse') == 'cemetery' or a == 'grave_yard':
        return 'K', 'cemetery'
    if h == 'milestone':
        return 'D', 'km'
    if p.get('traffic_sign') == 'city_limit':
        return 'D', 'sign'
    if h == 'motorway_junction':
        return 'D', 'junction'
    if p.get('place') in ('hamlet', 'suburb', 'neighbourhood', 'quarter', 'isolated_dwelling', 'locality'):
        return 'Q', 'place'
    if m == 'works':
        return 'O', 'works'
    if p.get('leisure') in ('stadium', 'sports_centre'):
        return 'O', 'stadium'
    if p.get('office') or p.get('craft'):
        return 'O', 'office'
    return None


def name2(p, k):
    """Назва для v2: вивіска (name:uk → name → мережа); кілометровий стовп — «км N»; розв'язка — номер."""
    g, sub = k
    if k == ('D', 'km'):
        v = p.get('distance') or p.get('pk') or p.get('ref') or p.get('name')
        v = SP.sub(' ', str(v)).strip() if v else ''
        return ('км ' + v.replace('km', '').replace('км', '').strip()) if v and any(c.isdigit() for c in v) else ''
    keys = ('name:uk', 'name') + (('brand:uk', 'brand', 'operator') if g in 'SEAPRG' else ()) + (('ref',) if k == ('D', 'junction') else ())
    for key in keys:
        v = p.get(key)
        if isinstance(v, str):
            v = SP.sub(' ', v).strip().strip(',;')
            if v:
                return v if len(v) <= MAX_NAME2 else v[:MAX_NAME2 - 1] + '…'
    return ''


def wfrac(lon, lat):
    r = math.radians(lat)
    return (lon + 180.0) / 360.0, (1.0 - math.log(math.tan(r) + 1.0 / math.cos(r)) / math.pi) / 2.0


def read2(path):
    """Точки v2: [lat, lon, номер виду, назва] без дублів (той самий вид і назва ближче NEAR — одне місце)."""
    rows, stat = [], defaultdict(int)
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
            k = kind2(p)
            if not k:
                stat['other'] += 1
                continue
            nm = name2(p, k)
            if not nm and KINDS2[KID[k]][2] is None:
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
            rows.append([lat, lon, KID[k], nm])
    # дублі: сітка ~NEAR м; ключ — вид і назва (без назви — підпис виду: два «Переїзди» поруч — один)
    rows.sort(key=lambda r: (r[2], r[3], r[0], r[1]))
    seen, out = defaultdict(list), []
    for r in rows:
        ky = 111320.0
        kx = ky * math.cos(math.radians(r[0]))
        cell = (r[2], r[3].lower(), int(r[0] * ky / (NEAR * 4)), int(r[1] * kx / (NEAR * 4)))
        dup = False
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for q in seen.get((cell[0], cell[1], cell[2] + dy, cell[3] + dx), ()):
                    if math.hypot((r[0] - q[0]) * ky, (r[1] - q[1]) * kx) < NEAR:
                        dup = True
        if dup:
            stat['dup'] += 1
            continue
        seen[cell].append(r)
        out.append(r)
    return out, stat


def base2(r):
    """Базовий масштаб точки: вид; без назви — на один дрібніше, зупинка без назви — лише зовсім зблизька (їх дуже багато)."""
    g, sub, _, z = KINDS2[r[2]]
    if r[3]:
        return z
    return 16 if (g, sub) == ('B', 'stop') else min(16, z + 1)


def rank2(rows):
    """Масштаб показу кожної точки (mz): на масштабах 11…16 у клітинці CELL_PX лишаються PER_CELL найкращих — спершу вид із меншим
    базовим масштабом, далі з назвою, далі частіша назва (мережу впізнати легше). Не раніше базового масштабу виду; решта — 17."""
    freq = defaultdict(int)
    for r in rows:
        if r[3]:
            freq[r[3].lower()] += 1
    base = [base2(r) for r in rows]
    pri = [(base[i], 0 if r[3] else 1, -freq[r[3].lower()] if r[3] else 0, r[0], r[1]) for i, r in enumerate(rows)]
    order = sorted(range(len(rows)), key=lambda i: pri[i])
    xy = [wfrac(r[1], r[0]) for r in rows]
    mz = [17] * len(rows)
    for z in range(ZMIN, ZMAX + 1):
        n = (256 << z) / CELL_PX
        used = defaultdict(int)
        for i in order:
            if mz[i] <= z:
                used[(int(xy[i][0] * n), int(xy[i][1] * n))] += 1
        for i in order:
            if mz[i] <= z or base[i] > z:
                continue
            c = (int(xy[i][0] * n), int(xy[i][1] * n))
            if used[c] < PER_CELL:
                used[c] += 1
                mz[i] = z
    return mz


def varint(v):
    out = bytearray()
    while True:
        b = v & 0x7f
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def pack2(pts):
    """pts: [(tx, ty, px, py, mz, вид, назва)] у межах пачки → байти пачки RLM2 (до gzip)."""
    cells = defaultdict(list)
    for tx, ty, px, py, mz, k, nm in pts:
        cells[(ty, tx)].append((py, px, mz, k, nm))
    did, dic = {}, []
    idx, xy, kd, rk, nmb = bytearray(), bytearray(), bytearray(), bytearray(), bytearray()
    n = prev = 0
    for (ty, tx), cp in sorted(cells.items()):
        idx += bytes((tx, ty)) + varint(len(cp))
        for py, px, mz, k, nm in sorted(cp):
            i = did.get(nm)
            if i is None:
                i = did[nm] = len(dic)
                dic.append(nm)
            xy += bytes((px, py))
            kd += varint(k)
            rk.append(mz)
            d = i - prev
            nmb += varint((d << 1) ^ (d >> 63))
            prev = i
            n += 1
    secs = [bytes(idx), bytes(xy), bytes(kd), bytes(rk), bytes(nmb), '\n'.join(dic).encode('utf-8')]
    return b'RLM2' + struct.pack('<IHIIIIII', n, len(cells), *[len(x) for x in secs]) + b''.join(secs)


def build2(src, out, date):
    rows, stat = read2(src)
    mz = rank2(rows)
    packs = defaultdict(list)
    n14 = 1 << 14
    for r, z in zip(rows, mz):
        fx, fy = wfrac(r[1], r[0])
        fx, fy = fx * n14, fy * n14
        tx, ty = int(fx), int(fy)
        packs[(tx >> 6, ty >> 6)].append((tx & 63, ty & 63, min(255, int((fx - tx) * 256)), min(255, int((fy - ty) * 256)), z, r[2], r[3]))
    d = os.path.join(out, 'lmk', 'v2')
    os.makedirs(d, exist_ok=True)
    index = {'v': 2, 'date': date, 'pz': PZ, 'total': 0, 'bytes': 0, 'kinds': [list(k) for k in KINDS2], 'groups': defaultdict(int), 'packs': {}}
    for (x, y), pts in sorted(packs.items()):
        gz = gzip.compress(pack2(pts), 9, mtime=0)
        with open(os.path.join(d, '%d_%d.bin.gz' % (x, y)), 'wb') as f:
            f.write(gz)
        index['packs']['%d_%d' % (x, y)] = [len(pts), len(gz)]
        index['total'] += len(pts)
        index['bytes'] += len(gz)
        for pt in pts:
            index['groups'][KINDS2[pt[5]][0]] += 1
    index['groups'] = dict(sorted(index['groups'].items()))
    with open(os.path.join(d, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, separators=(',', ':'))
    byz = defaultdict(int)
    for z in mz:
        byz[z] += 1
    print('v2: орієнтирів:', index['total'], 'пачок:', len(index['packs']), 'байтів gz:', index['bytes'], 'за групами:', index['groups'],
          'за масштабом показу:', dict(sorted(byz.items())), 'відкинуто:', dict(stat), file=sys.stderr)


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    src, out = sys.argv[1], sys.argv[2]
    date = sys.argv[3] if len(sys.argv) > 3 else datetime.date.today().strftime('%Y%m%d')
    build1(src, out, date)
    build2(src, out, date)


if __name__ == '__main__':
    main()
