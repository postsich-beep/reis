#!/bin/bash
# Знімки для Google Play (store/): справжня офлайн-карта — квадрат Львова з tests/fixtures/city.pmtiles, стенд tests/e2e.mjs.
# Запуск із кореня сховища:  bash tools/store/shots.sh [тека]   (за замовчуванням — /tmp/reis-store; потім перенести потрібні в store/)
# Точки рейсу — нейтральні (вулиця Олександра Козловського → вулиця Хуторівка), не особисті адреси.
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd); OUT=${1:-/tmp/reis-store}; T=$ROOT/tests/.store-shots.mjs
sed -n '1,/^const app = (page, fn, arg)/p' "$ROOT/tests/e2e.mjs" > "$T"
cat "$ROOT/tools/store/shots.inc.mjs" >> "$T"
PA=${PA:-49.7998,24.0490} PB=${PB:-49.8016,24.0552} PEN=${PEN:-3} AT=${AT:-0.2} OUT=$OUT node "$T"; rm -f "$T"
echo "→ $OUT"
