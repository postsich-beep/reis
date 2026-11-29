#!/usr/bin/env bash
# (оболонка №11) Підпис оновлення інтерфейсу: web.zip → web.zip.sig (ECDSA P-256, SHA-256, DER — як `openssl dgst -sign`).
# Викликають build.yml і restore.yml:  WEB_SIGN_KEY=<закритий ключ PEM> bash tools/sign-web.sh out/web.zip
#
#  • Секрету WEB_SIGN_KEY немає і відкритих ключів у сховищі немає — підпису немає (як до оболонки №11), збірка йде далі.
#  • Відкриті ключі є (android/app/src/main/assets/webkeys/*.pem), а секрету немає — ЗУПИНЯЄМОСЬ: телефони з таким APK
#    непідписане оновлення не приймуть, випускати його нема сенсу.
#  • Секрет є — підписуємо й одразу перевіряємо підпис робочим відкритим ключем (webkeys/web-1.pem): не зійшовся — ЗУПИНЯЄМОСЬ
#    (у секреті ключ не від тієї пари — телефони відкинули б оновлення). Ключів у сховищі ще немає — підпис публікуємо
#    з попередженням (телефони його поки не перевіряють).
# Сума підпису дописується в SHA256SUMS поруч із файлом (якщо він є).
set -euo pipefail

ZIP="${1:?потрібен шлях до web.zip}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEYS="${WEB_KEYS_DIR:-$ROOT/android/app/src/main/assets/webkeys}"
SIG="$ZIP.sig"
test -s "$ZIP" || { echo "::error::немає $ZIP"; exit 1; }

shopt -s nullglob
PUBS=("$KEYS"/*.pem)
shopt -u nullglob

if [ -z "${WEB_SIGN_KEY:-}" ]; then
  if [ "${#PUBS[@]}" -gt 0 ]; then
    echo "::error::У ${KEYS#$ROOT/} є відкриті ключі (${#PUBS[@]}), а секрету WEB_SIGN_KEY немає — телефони з цим APK не приймуть оновлення без підпису. Додайте секрет (Settings → Secrets and variables → Actions) або приберіть ключі зі сховища."
    exit 1
  fi
  echo "::notice::Підпис web.zip вимкнено: немає секрету WEB_SIGN_KEY і відкритих ключів у ${KEYS#$ROOT/}."
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
umask 077
printf '%s\n' "$WEB_SIGN_KEY" > "$TMP/web.key"
if ! openssl pkey -in "$TMP/web.key" -noout -text 2>/dev/null | grep -Eq 'prime256v1|P-256'; then
  echo "::error::Секрет WEB_SIGN_KEY — не закритий ключ ECDSA P-256 у форматі PEM."
  exit 1
fi
openssl dgst -sha256 -sign "$TMP/web.key" -out "$SIG" "$ZIP"
rm -f "$TMP/web.key"

# Перевіряємо робочим відкритим ключем web-1.pem (запасний web-2.pem телефон теж приймає; перейти на запасний —
# WEB_SIGN_PUB=…/web-2.pem у кроці збірки разом зі зміною секрету). Робочого файлу немає — будь-яким ключем із папки.
PRIMARY="${WEB_SIGN_PUB:-$KEYS/web-1.pem}"
if [ "${#PUBS[@]}" -eq 0 ]; then
  echo "::warning::Відкритих ключів у ${KEYS#$ROOT/} ще немає — підпис публікуємо, але телефони його поки не перевіряють."
else
  if [ -f "$PRIMARY" ]; then CHECK=("$PRIMARY"); else CHECK=("${PUBS[@]}"); fi
  OK=""
  for k in "${CHECK[@]}"; do
    if openssl dgst -sha256 -verify "$k" -signature "$SIG" "$ZIP" >/dev/null 2>&1; then OK="$k"; break; fi
  done
  if [ -z "$OK" ]; then
    rm -f "$SIG"
    echo "::error::Підпис web.zip не перевіряється відкритим ключем ${CHECK[*]#$ROOT/} — у секреті WEB_SIGN_KEY ключ не від тієї пари. Випуск зупинено."
    exit 1
  fi
  echo "Підпис web.zip перевірено ключем ${OK#$ROOT/}"
fi

D="$(dirname "$SIG")"
if [ -f "$D/SHA256SUMS" ]; then (cd "$D" && sha256sum "$(basename "$SIG")" >> SHA256SUMS); fi
ls -la "$SIG"
