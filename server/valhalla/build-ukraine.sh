#!/usr/bin/env bash
# Карта доріг України для сервера маршрутів: завантажити витяг OpenStreetMap (Geofabrik), зібрати конфіг, адмінкордони,
# часові пояси й плитки графа. Усе — в образі reis-valhalla (build-image.sh). Час кожного кроку пишеться в build.log.
# Запуск:  ./build-ukraine.sh                       (дані — у ~/valhalla-data)
#          DATA=/srv/valhalla THREADS=4 ./build-ukraine.sh
# Ресурси для України НЕ виміряні: документація дає лише всю планету (4 ядра, 16 ГБ, ~15 год); за пропорцією — десятки хвилин,
# 4–8 ГБ пам'яті, 10–20 ГБ диска. Якщо збірку вбиває нестача пам'яті — THREADS=2.
set -euo pipefail
VER="${VALHALLA_VERSION:-3.9.3}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${DATA:-$HOME/valhalla-data}"
IMG="${IMG:-reis-valhalla:$VER}"
THREADS="${THREADS:-$(nproc)}"
PBF_URL="${PBF_URL:-https://download.geofabrik.de/europe/ukraine-latest.osm.pbf}"
PBF="ukraine-latest.osm.pbf"

mkdir -p "$DATA"
LOG="$DATA/build.log"
step() { echo "== $(date '+%F %T') $*" | tee -a "$LOG"; }
run() { docker run --rm -i -u "$(id -u):$(id -g)" -v "$DATA:/data" -w /data "$IMG" "$@"; }
docker image inspect "$IMG" >/dev/null 2>&1 || { echo "Немає образу $IMG — спершу ./build-image.sh" >&2; exit 1; }

step "витяг OSM: $PBF_URL"
curl -fL --retry 3 -o "$DATA/$PBF.part" "$PBF_URL"
curl -fsSL --retry 3 -o "$DATA/$PBF.md5" "$PBF_URL.md5"
( cd "$DATA" && mv "$PBF.part" "$PBF" && md5sum -c "$PBF.md5" ) | tee -a "$LOG"

step "конфіг valhalla.json (свої швидкості, до 3 варіантів)"
cp "$HERE/default_speeds.json" "$DATA/default_speeds.json"
# use_urban_tag НЕ вмикаємо: тоді щільність стала б нулем усюди й зникли б міські швидкості; тижневих профілів швидкостей
# (historical traffic) теж не беремо — з ними сервер не дає запасних варіантів
run valhalla_build_config \
  --mjolnir-tile-dir /data/valhalla_tiles \
  --mjolnir-tile-extract /data/valhalla_tiles.tar \
  --mjolnir-traffic-extract /data/traffic.tar \
  --mjolnir-admin /data/admins.sqlite \
  --mjolnir-timezone /data/timezones.sqlite \
  --mjolnir-default-speeds-config /data/default_speeds.json \
  --mjolnir-concurrency "$THREADS" \
  --service-limits-max-alternates 3 \
  > "$DATA/valhalla.json"
python3 -c "import json,sys; c=json.load(open(sys.argv[1])); assert c['service_limits']['max_alternates']==3; assert c['mjolnir']['default_speeds_config']=='/data/default_speeds.json'; print('valhalla.json — гаразд')" "$DATA/valhalla.json" | tee -a "$LOG"

step "адмінкордони (країна для швидкостей і правил руху)"
run valhalla_build_admins -c /data/valhalla.json "/data/$PBF" 2>&1 | tail -n 3 | tee -a "$LOG"

step "часові пояси"
run valhalla_build_timezones > "$DATA/timezones.sqlite"

step "плитки графа (найдовший крок)"
rm -rf "$DATA/valhalla_tiles"
T0=$(date +%s)
# пам'ять міряємо зсередини контейнера (пік — у cgroup), час — тут
if ! run sh -c 'valhalla_build_tiles -c /data/valhalla.json "/data/'"$PBF"'" > /data/tiles.log 2>&1; rc=$?; cat /sys/fs/cgroup/memory.peak 2>/dev/null > /data/tiles.mem || true; exit $rc'; then
  tail -n 20 "$DATA/tiles.log" >&2; echo "Плитки не зібрались — див. $DATA/tiles.log (часто — забракло пам'яті: THREADS=2)" >&2; exit 1
fi
echo "плитки: $(( ($(date +%s) - T0) / 60 )) хв; пік пам'яті: $(awk '{printf "%.1f ГБ", $1/1073741824}' "$DATA/tiles.mem" 2>/dev/null || echo 'не відомо')" | tee -a "$LOG"

step "один файл плиток (швидший старт сервера)"
run valhalla_build_extract -c /data/valhalla.json -v 2>&1 | tail -n 3 | tee -a "$LOG"
du -sh "$DATA/valhalla_tiles.tar" | tee -a "$LOG"

step "готово — запуск: docker compose up -d (див. README.md)"
