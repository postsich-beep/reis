#!/usr/bin/env bash
# Повний прогін наскрізної перевірки (tests/e2e.mjs) на КОПІЇ дерева в тимчасовій теці — щоб правки, які тим часом
# з'являються в робочій копії (інші сесії, гілки), не змішались із прогоном, а прогін нічого не писав у репозиторій.
#
#   tests/run-full.sh                    # усі проходи: два потоки, потім чутливі до часу — одним потоком, упалі — ще раз
#   JOBS=1 tests/run-full.sh             # усе одним потоком (машина зайнята іншими)
#   SHOTS=1 tests/run-full.sh            # ще й знімки екрана (тека shots у теці прогону)
#   OUT=/шлях/до/теки tests/run-full.sh  # куди класти копію дерева й журнали (інакше — нова тека в $TMPDIR, або /tmp)
#   RETRY=0 tests/run-full.sh            # не повторювати впалих проходів
#   ONLY='1,49,mic' tests/run-full.sh    # лише ці проходи (тим самим порядком: паралельні, потім чутливі до часу)
#
# Триває близько години (≈ 3000 пунктів). Кожен прохід — окремий запуск (свій журнал logs/<прохід>.log і час), тож упалий
# видно одразу й повторити його можна окремо: ONLY=<прохід> node tests/e2e.mjs.
# Відомі збої за часом під навантаженням (±100 у проходах 1, 12, 22, 26, 32; також 4, 34, 39): тому їх ганяємо одним
# потоком, а впалі — повторюємо ще раз; падіння, що повторилось, — вже не стенд.
# Проходи vpreal, addrreal і lmkreal (справжня картотека, справжні пачки номерів і орієнтирів) і look (знімки вигляду «до / після») — лише на прохання,
# тут не запускаються.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
RUN=${OUT:-$(mktemp -d "${TMPDIR:-/tmp}/reis-full-XXXXXX")}
TREE=$RUN/tree LOGS=$RUN/logs
mkdir -p "$TREE" "$LOGS"
JOBS=${JOBS:-2} RETRY=${RETRY:-1}

# ---- копія дерева (без .git, node_modules, знімків і збірок Android) ----
tar -C "$ROOT" --exclude=./.git --exclude=./node_modules --exclude=./shots --exclude=./out \
    --exclude=./android/.gradle --exclude=./android/build --exclude=./android/app/build -cf - . | tar -C "$TREE" -xf - || exit 2
if [ -e "$ROOT/node_modules" ]; then ln -sfn "$(readlink -f "$ROOT/node_modules")" "$TREE/node_modules"
else echo "немає node_modules: npm install --no-save playwright-core (у корені репозиторію)"; exit 2; fi
git -C "$ROOT" log -1 --format='коміт %h · %s' > "$RUN/commit.txt" 2>/dev/null || true
cd "$TREE" || exit 2

# ---- які проходи ----
ALL=$(grep -o "run('[^']*')" tests/e2e.mjs | sed "s/run('\(.*\)')/\1/" | awk '!s[$0]++' | grep -v -x -e vpreal -e addrreal -e lmkreal -e look)
if [ -n "${ONLY:-}" ]; then ALL=$(echo "$ONLY" | tr ',' '\n' | grep -v '^$'); fi
# чутливі до часу (сценарії в реальному часі, звіряння з часом стенда): одним потоком, після решти
SERIAL_SET=" 1 4 12 22 26 32 34 39 44 45 46 47 48 49 52 53 59 mic "
PAR=() SER=()
for p in $ALL; do case "$SERIAL_SET" in *" $p "*) SER+=("$p") ;; *) PAR+=("$p") ;; esac; done

one() {   # один прохід → logs/<id>.log, рядок у times.txt
  local p=$1 t0 t1 shots=()
  [ -n "${SHOTS:-}" ] && shots=(--shots "$RUN/shots")
  t0=$(date +%s)
  ONLY="$p" node tests/e2e.mjs "${shots[@]}" > "$LOGS/$p.log" 2>&1
  t1=$(date +%s)
  echo "$p $((t1 - t0)) $(grep -c '^PASS' "$LOGS/$p.log") $(grep -c '^FAIL' "$LOGS/$p.log")" >> "$RUN/times.txt"
}
worker() { local i; for ((i = $1; i < ${#PAR[@]}; i += JOBS)); do one "${PAR[$i]}"; done; }

: > "$RUN/times.txt"
T0=$(date +%s)
echo "прогін у $RUN · $(cat "$RUN/commit.txt" 2>/dev/null) · потоків $JOBS · проходів ${#PAR[@]} + ${#SER[@]} одним потоком"
for ((w = 0; w < JOBS; w++)); do worker "$w" & done
wait
for p in "${SER[@]}"; do one "$p"; done

# ---- упалі (або обірвані: жодного PASS/FAIL) — ще раз, одним потоком ----
bad() { awk '$4 > 0 || ($3 == 0 && $4 == 0) { print $1 }' "$RUN/times.txt" | awk '!s[$0]++'; }
if [ "$RETRY" != 0 ]; then
  FIRST=$(bad)
  if [ -n "$FIRST" ]; then
    echo "упали з першого разу: $(echo $FIRST | tr ' ' ',') — повторюю одним потоком"
    for p in $FIRST; do mv "$LOGS/$p.log" "$LOGS/$p.first.log"; grep -v "^$p " "$RUN/times.txt" > "$RUN/t.tmp"; mv "$RUN/t.tmp" "$RUN/times.txt"; one "$p"; done
  fi
fi

# ---- підсумок ----
{
  echo "$(cat "$RUN/commit.txt" 2>/dev/null)"
  echo "прохід · секунд · пройдено · провалено"
  sort -t' ' -k1,1V "$RUN/times.txt"
  awk '{ p += $3; f += $4; s += $2 } END { printf "РАЗОМ: пройдено %d, провалено %d (сума часу проходів %d хв)\n", p, f, s / 60 }' "$RUN/times.txt"
  echo "тривав $(( ($(date +%s) - T0) / 60 )) хв"
  [ -n "${FIRST:-}" ] && echo "з першого разу падали (журнали *.first.log): $(echo $FIRST | tr ' ' ',')"
  for p in $(bad); do echo "--- $p"; grep -h '^FAIL' "$LOGS/$p.log" | cut -c1-500; grep -q '^\(PASS\|FAIL\)' "$LOGS/$p.log" || tail -5 "$LOGS/$p.log"; done
} | tee "$RUN/summary.txt"
[ -z "$(bad)" ]
