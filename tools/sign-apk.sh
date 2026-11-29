#!/usr/bin/env bash
# (п. 53) Підпис reis.apk з ротацією ключа (APK Signature Scheme v3, Android 9+).
#   bash tools/sign-apk.sh <apk>      — підписує файл на місці
# Старий ключ — android/keystore/reis.jks (пароль у android/app/build.gradle.kts; ключ вважаємо розкритим).
# Новий ключ — секрети GitHub: APK_KEYSTORE_B64 (файл PKCS12 у base64, псевдонім reis2), APK_KEYSTORE_PASS (пароль сховища =
# пароль ключа). Секретів немає — APK лишається підписаним старим ключем (як досі), у журналі попередження, збірка йде далі.
#
# Родовід ключів (lineage) «старий → новий» створюємо тут на кожній збірці, а не зберігаємо файлом у сховищі:
#  • новий закритий ключ є лише в секретах GitHub — створити й підписати родовід може тільки збірка;
#  • родовід — це лише два сертифікати й підпис старим ключем під новим сертифікатом із тими самими правами; Android приймає
#    будь-який правильний родовід з тими самими сертифікатами, тож новий файл на кожній збірці нічого не ламає;
#  • права старого ключа видно тут, у коді, а не в двійковому файлі.
# Права старого ключа в родоводі (значення за замовчуванням у apksig: INSTALLED_DATA, PERMISSION, SHARED_USER_ID, AUTH — так;
# ROLLBACK — ні; SigningCertificateLineage.SignerCapabilities.Builder.calculateDefaultFlags):
#   --set-installed-data true  — телефон із «Рейсом», підписаним старим ключем, приймає оновлення, підписане новим (без цього
#                                 оновлення не стане поверх, довелося б видаляти програму разом з офлайн-картою й голосом);
#   --set-rollback false       — APK, підписаний лише старим ключем, НЕ стає поверх програми, підписаної новим (головне: чужий APK
#                                 зі старим розкритим ключем більше не замінить «Рейс»);
#   --set-permission false, --set-shared-uid false, --set-auth false — старому ключу не довіряємо ні дозволів підписом, ні спільного
#                                 користувача, ні входу в облікові записи (програма цього не використовує — тож і старому ключу не треба).
# --rotation-min-sdk-version 28: новий ключ діє з Android 9 (без цього — лише з Android 13, v3.1).
set -euo pipefail

APK="${1:?потрібен шлях до APK}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
test -s "$APK" || { echo "::error::немає $APK"; exit 1; }
BT="$(ls -d "${ANDROID_HOME:?немає ANDROID_HOME}"/build-tools/*/ | sort -V | tail -1)"
SIGNER="${BT}apksigner"
test -x "$SIGNER" || { echo "::error::немає apksigner у $BT"; exit 1; }
echo "apksigner: $("$SIGNER" --version) ($BT)"

G="$ROOT/android/app/build.gradle.kts"
OLD_KS="$ROOT/android/keystore/reis.jks"
APK_OLD_PASS="$(sed -n 's/.*storePassword = "\([^"]*\)".*/\1/p' "$G" | head -1)"
APK_OLD_KEYPASS="$(sed -n 's/.*keyPassword = "\([^"]*\)".*/\1/p' "$G" | head -1)"
OLD_ALIAS="$(sed -n 's/.*keyAlias = "\([^"]*\)".*/\1/p' "$G" | head -1)"
export APK_OLD_PASS APK_OLD_KEYPASS
NEW_ALIAS="${APK_NEW_ALIAS:-reis2}"
sha() { tr -d ': \t' | tr 'A-F' 'a-f'; }

if [ -z "${APK_KEYSTORE_B64:-}" ] || [ -z "${APK_KEYSTORE_PASS:-}" ]; then
  echo "::warning::Секретів APK_KEYSTORE_B64 / APK_KEYSTORE_PASS немає — reis.apk підписано лише старим ключем, як досі (ротації ключа немає)."
  "$SIGNER" verify --print-certs "$APK" | grep -E 'certificate SHA-256' || true
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
umask 077
if ! printf '%s' "$APK_KEYSTORE_B64" | tr -d ' \r\n' | base64 -d > "$TMP/reis2.p12" 2>/dev/null || [ ! -s "$TMP/reis2.p12" ]; then
  echo "::error::APK_KEYSTORE_B64 — не base64 файлу сховища ключів."; exit 1
fi
NEW_SHA="$(keytool -list -v -keystore "$TMP/reis2.p12" -storetype PKCS12 -storepass:env APK_KEYSTORE_PASS -alias "$NEW_ALIAS" 2>/dev/null | sed -n 's/^[[:space:]]*SHA256: //p' | head -1 | sha)"
OLD_SHA="$(keytool -list -v -keystore "$OLD_KS" -storepass:env APK_OLD_PASS -alias "$OLD_ALIAS" 2>/dev/null | sed -n 's/^[[:space:]]*SHA256: //p' | head -1 | sha)"
[ -n "$NEW_SHA" ] || { echo "::error::Новий ключ не відкрився: перевірте APK_KEYSTORE_B64 (PKCS12 у base64), APK_KEYSTORE_PASS і псевдонім $NEW_ALIAS."; exit 1; }
[ -n "$OLD_SHA" ] || { echo "::error::Старий ключ ($OLD_KS) не відкрився."; exit 1; }
[ "$NEW_SHA" != "$OLD_SHA" ] || { echo "::error::Новий ключ — той самий, що й старий."; exit 1; }
echo "старий сертифікат SHA-256: $OLD_SHA"
echo "новий сертифікат SHA-256:  $NEW_SHA"

OLD=(--ks "$OLD_KS" --ks-key-alias "$OLD_ALIAS" --ks-pass env:APK_OLD_PASS --key-pass env:APK_OLD_KEYPASS)
NEW=(--ks "$TMP/reis2.p12" --ks-type PKCS12 --ks-key-alias "$NEW_ALIAS" --ks-pass env:APK_KEYSTORE_PASS --key-pass env:APK_KEYSTORE_PASS)

"$SIGNER" rotate --out "$TMP/reis.lineage" \
  --old-signer "${OLD[@]}" --set-installed-data true --set-rollback false --set-shared-uid false --set-permission false --set-auth false \
  --new-signer "${NEW[@]}"
"$SIGNER" sign "${OLD[@]}" --next-signer "${NEW[@]}" --lineage "$TMP/reis.lineage" --rotation-min-sdk-version 28 \
  --out "$TMP/signed.apk" "$APK"

echo "--- apksigner verify --verbose --print-certs"
V="$("$SIGNER" verify --verbose --print-certs "$TMP/signed.apk" 2>&1)" || { echo "$V"; echo "::error::apksigner verify: підпис не перевіряється"; exit 1; }
echo "$V" | grep -v '^WARNING' | head -40
echo "--- родовід ключів (права старого)"
"$SIGNER" lineage --in "$TMP/reis.lineage" --print-certs -v 2>&1 | head -40 || true
echo "$V" | grep -q 'Verified using v3 scheme (APK Signature Scheme v3): true' || { echo "::error::немає підпису v3 — ротація не застосована"; exit 1; }
echo "$V" | tr 'A-F' 'a-f' | grep -q "$NEW_SHA" || { echo "::error::серед підписантів немає нового ключа"; exit 1; }
mv "$TMP/signed.apk" "$APK"
echo "### reis.apk підписано з ротацією ключа (старий → новий, Android 9+)" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
