---
paths:
  - ".github/**"
---

# Сборка и выпуск (`.github/workflows/`)

- `build.yml`: любой push в `main` (кроме правок только в `firmware/**` и `docs/**`) собирает APK и `web.zip` и публикует релиз
  `latest` — оба телефона обновятся сами. Если `web` не больше опубликованного, собирает с номером опубликованный + 1. Задача
  `tests` идёт отдельно (`continue-on-error`) и выпуск не держит. Каждая сборка кладёт ещё чернетку-архив `archive-v…`.
- `restore.yml` — откат веб-части из архива (новый номер, APK тот же); после него — обязательный `git revert` в `main`.
  Подробно — `docs/rollback.md`.
- `osm-data.yml` (2-го числа и вручную) сам коммитит в `main` данные OSM с `web` + 1 — это тоже выпуск; `addr-data.yml` пишет в
  ветку `addr`, `lmk-data.yml` (ориентиры: наборы `v1/` для 1.1.59 и `v2/` — с 1.1.60; до публикации сверяет сборщик с образцом) — в ветку `lmk`; `offline-map.yml`, `voices.yml` — свои релизы (`data`, `voices`); `firmware.yml` — prerelease `firmware-v*`;
  `apk-check.yml` — сборка APK на ветках `release-*` без выпуска.
- Ошибка в yml ломает выпуск, но не телефоны. Проверять — `workflow_dispatch` на ветке. Секреты (`WEB_SIGN_KEY`,
  `APK_KEYSTORE_B64`, `APK_KEYSTORE_PASS`, `FW_SIGN_KEY`) задаёт владелец в браузере; значения в лог и в файлы не выводить.
- Известное (п. 47, не сделано): `softprops/action-gh-release@v2` и прочие действия не закреплены по SHA; `basemaps-assets` —
  `git clone` без привязки к коммиту; у sherpa-onnx нет сверки sha256.
