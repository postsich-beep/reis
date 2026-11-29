#!/usr/bin/env bash
# Перевірка файлів цієї папки без збірки: синтаксис скриптів, будова файла швидкостей (як її читає Valhalla — speed_assigner.h),
# docker-compose.yml, і що правка наценок накладається на dynamiccost.h потрібної версії (його беремо з GitHub, якщо є мережа).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VER="${VALHALLA_VERSION:-3.9.3}"
cd "$HERE"
for f in build-image.sh build-ukraine.sh check.sh; do bash -n "$f"; echo "bash -n $f — гаразд"; done
python3 - <<'EOF'
import json
d = json.load(open('default_speeds.json'))
assert isinstance(d, list) and d, 'має бути масив'
codes = set()
for e in d:
    code = e.get('iso3166-1', '') + ('.' + e['iso3166-2'] if 'iso3166-2' in e else '')
    assert code not in codes, 'повтор ' + code; codes.add(code)
    for zone in ('rural', 'suburban', 'urban'):
        z = e[zone]
        for k, n in (('way', 8), ('link_exiting', 5), ('link_turning', 5), ('roundabout', 8)):
            assert len(z[k]) == n and all(isinstance(v, int) and 0 < v <= 140 for v in z[k]), f'{code or "(усі)"} {zone}.{k}: {n} швидкостей 1…140'
        for k in ('driveway', 'alley', 'parking_aisle', 'drive-through'):
            assert isinstance(z[k], int) and 0 < z[k] <= 140, f'{zone}.{k}'
    # місто не швидше за заміську дорогу того самого класу
    assert all(u <= s <= r for u, s, r in zip(e['urban']['way'], e['suburban']['way'], e['rural']['way'])), 'місто ≤ передмістя ≤ поза містом'
print('default_speeds.json — гаразд:', ', '.join(sorted(c or '(решта світу)' for c in codes)))
try:
    import yaml
    c = yaml.safe_load(open('docker-compose.yml'))
    assert set(c['services']) == {'valhalla', 'caddy'}
    print('docker-compose.yml — гаразд')
except ImportError:
    print('docker-compose.yml — не перевірено (немає python3-yaml)')
EOF
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/valhalla/sif"
if curl -fsSL -m 60 -o "$T/valhalla/sif/dynamiccost.h" "https://raw.githubusercontent.com/valhalla/valhalla/$VER/valhalla/sif/dynamiccost.h"; then
  ( cd "$T" && git init -q . && git apply --check "$HERE/dynamiccost-density.patch" ) && echo "dynamiccost-density.patch накладається на Valhalla $VER — гаразд"
else
  echo "dynamiccost.h $VER не завантажився — правку не перевірено"
fi
