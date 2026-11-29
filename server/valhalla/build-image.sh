#!/usr/bin/env bash
# Збирає Docker-образ Valhalla з нашою правкою наценок за щільну забудову (dynamiccost-density.patch).
# Наценки — константи коду (valhalla/sif/dynamiccost.h), параметром запиту їх не вимкнути, тож потрібна своя збірка.
# Запуск:  ./build-image.sh            (версія Valhalla — 3.9.3, образ reis-valhalla:3.9.3)
#          VALHALLA_VERSION=3.9.3 CONCURRENCY=4 WORK=~/valhalla-src ./build-image.sh
# Довго (компіляція C++): на 4 ядрах — орієнтовно година й більше, пам'яті — від 8 ГБ; на 2 ядрах не запускати (не виміряно).
set -euo pipefail
VER="${VALHALLA_VERSION:-3.9.3}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${WORK:-$HOME/valhalla-src}"
IMG="${IMG:-reis-valhalla:$VER}"

command -v git >/dev/null || { echo "Потрібен git" >&2; exit 1; }
command -v docker >/dev/null || { echo "Потрібен Docker" >&2; exit 1; }

if [ ! -d "$WORK/.git" ]; then
  echo "== Завантажую Valhalla $VER у $WORK"
  git clone --branch "$VER" --depth 1 --recurse-submodules --shallow-submodules https://github.com/valhalla/valhalla.git "$WORK"
fi
cd "$WORK"
git checkout -q -- valhalla/sif/dynamiccost.h                       # повторний запуск — з чистого файла
echo "== Накладаю правку наценок"
git apply --check "$HERE/dynamiccost-density.patch"
git apply "$HERE/dynamiccost-density.patch"
grep -q 'densityfactor\[d\] = 1.0f' valhalla/sif/dynamiccost.h || { echo "Правка не наклалась" >&2; exit 1; }

echo "== Збираю образ $IMG"
docker build -f docker/Dockerfile --build-arg CONCURRENCY="${CONCURRENCY:-$(nproc)}" --build-arg VERSION_MODIFIER="reis-$(git rev-parse --short HEAD)" -t "$IMG" .
echo "== Готово: $IMG"
