# NEXUS SPINOFF — полный контекст для новой AI-сессии (один файл)

Обновлено: 2026-10-25, вечер. Репозиторий: `E:\Nexus` (git main). Читай ЭТОТ файл целиком — он заменяет все остальные документы.

## СТАТУС НА СЕЙЧАС (последний прогон)

ЗЕЛЁНЫЕ: shared 12/12 · luau-analyzer 47/47 · hub 39/39 (embedded-PG интеграционные) · desktop (последний полный = 71/71 + добавлены autodirector 5/5 и video-nl JSON-тесты ~24/24 — финальный полный прогон ПРЕРВАН, нужно перезапустить) · lune 43/43 (events 21 + client 7 + server 15). Typecheck: 0 ошибок.

Последние коммиты: e93289c стабилизация → cfb5756 [vision-e2e] → 470a37f [video-ui] → 8eb6de6 [docs] → **НЕЗАКОММИЧЕНО: автономный AI-видеомонтаж (см. ниже) — ЗАКОММИТИТЬ ПЕРВЫМ ДЕЛОМ**.

## ЧТО НЕЗАКОММИЧЕНО (готово, протестировано, лежит в дереве)

Автономный AI-монтаж «промт → сами снимаем в игре → сами монтируем»:
- `electron/video/autodirector.ts` — VideoDirector: автоопределение запроса на съёмку (RU/EN) → захват кадров через Studio MCP (`start_stop_play` + `screen_capture` c обязательным `studio_id` из `list_roblox_studios`) → ffmpeg-сборка кадров в mp4 (энкодер-адаптивная) → детект сцен → NL-монтаж (детерминированный → агент → авто-хайлайты как фолбэк, отказы = безопасная деградация). Тесты 5/5 (реальный ffmpeg, fake Studio).
- `nl-edit.ts` — `extractAgentClips()`: лечит «ошибки с json» — понимает диалекты агентов: голый массив, `{clips|timeline|clipList|result:[...]}`, markdown-fences, прозу вокруг, **запятые в конце** (классика), двойные finished-события. Тесты на все диалекты добавлены.
- IPC `video:autodirect` + preload + UI: две кнопки в Video Studio — «🎬 Снять в игре и смонтировать» и «🎬 Снять и смонтировать с AI».
- Studio-мост подтверждён живьём: инстанс «FPV GAME» (placeId 84903166565804), `screen_capture` отдаёт JPEG base64 ~172КБ, 28 инструментов, studio_id обязателен на каждом вызове КРОМЕ list_roblox_studios.

## ПЕРВОЕ ДЕЙСТВИЕ НОВОЙ СЕССИИ

```bash
cd E:\Nexus
git add -A && git -c user.name="NEXUS Build" -c user.email="nexus@local" commit -m "Autonomous AI video: Studio-capture director, agent-JSON dialect hardening, autodirect IPC+UI (tests 5/5 + json dialects)"
cd apps/desktop && ./node_modules/.bin/tsc --noEmit -p tsconfig.json   # должно быть 0
./node_modules/.bin/vitest run                                         # ПРЕРВАН в прошлый раз — прогнать целиком и зафиксировать
```

Если video-nl падает на строке с ```` ```json ```` — это съеденный `\n` в строке-тесте (уже исправлено в дереве, проверить что фикс на месте, строки ~88-91).

## ЖИВАЯ ВЕРИФИКАЦИЯ АВТОСЪЁМКИ (не выполнена — следующая по плану)

Запусти сессию, потребуй у пользователя открытый Roblox Studio с местом «FPV GAME» (MCP включён), затем в приложении: Video Studio → создать проект → ввод «сними в игре 8 секунд и сделай вертикальные хайлайты» → кнопка 🎬. Ожидание: playtest стартует, ~16-48 кадров (интервал 500мс), mp4 собирается, сцены режутся, таймлайн появляется. Для экспорта — кнопка Export (ffmpeg-конвейер проверен). Гейт на реальный AI-монтаж: `NEXUS_REAL_AI=1 ./node_modules/.bin/vitest run tests/nl-video-real.test.ts` (живой claude уже вернул валидный таймлайн однажды: `a1:32-45 highlight x1.5 + a2:0-30`).

## КРИТИЧЕСКИЕ ГРАБЛИ (не повторять!)

1. **Python-heredoc через bash ест `\n` и `\\` в патчах** → сломанные строки в тестах/регэкспах. Патчи — ТОЛЬКО инструментами Write/Edit или коротким `python -c` с chr(10)/chr(92) для спецсимволов. Уже 4 раза на этом горели.
2. **Electron main НЕ имеет глобального WebSocket** — fallback на пакет `ws` уже вшит в SyncService; не ломай.
3. **HubClient: content-type json ТОЛЬКО когда есть body** — Fastify отвергает пустое тело с json-хедером.
4. **Claude CLI: промт через STDIN, не аргумент** — Windows cmd ломает многострочные кавычки.
5. **`assembleFrames` требует await** — ffprobe гонится раньше сборки (уже await, не потеряй).
6. **killTree (taskkill /T /F)** — обычный kill не убивает внуков shell:true.
7. pnpm 12: новые нативные пакеты → `pnpm approve-builds <pkg>` + onlyBuiltDependencies (переехало в pnpm-workspace.yaml `allowBuilds`).
8. ffmpeg: PATH-сборка древняя (2013), CapCut без libx264/libass — используй `videoBinaryInfo()`/`videoEncodeArgs()`; субтитры → .srt-сайдкар.
9. npx тянет мусорный пакет `tsc` — всегда `./node_modules/.bin/tsc` и `./node_modules/.bin/vitest`.
10. Параллельные subagents падают «model concurrency limit exceeded» — только последовательные. Витест: `fileParallelism: false` (процесс-тяжёлые сьюты).
11. Два Electron-инстанса: `app.setPath('userData')` ДО app ready (profile lock), env `NEXUS_USER_DATA`.
12. `skipIf(!FLAG)` в vitest вычисляется на collection — до beforeAll; юзай runtime `ctx.skip()`.
13. Studio MCP: `studio_id` обязателен везде кроме `list_roblox_studios`; кадр = `[{type:'image', data:base64, mimeType}]`.
14. Синие/красные кадры для детектора сцен: сплошные цветовые «плашки» на границах (hue-фильтр testsrc2 детектор может не увидеть).

## АРХИТЕКТУРА (кратко)

- `apps/desktop` — Electron 45+React 19: движки `electron/{agents,orchestrator,mcp,sync,video,uigen,db}`, UI `src/views` (11), IPC-контракт `shared/ipc.ts`. Промпты claude → stdin; codex → `exec --json --image=`.
- `apps/hub` — Fastify+PostgreSQL+Hocuspocus: auth/invites/records/events/patches + `/api/ws`. Интеграционные сами поднимают embedded-postgres.
- `packages/shared` — zod-протокол; `packages/luau-analyzer` — граф Luau.
- `roblox/nexus-telemetry` — lune-тесты через aftman (`aftman.toml` пиннит lune).
- Оркестратор: research(read-only)→implementation(git-worktree+гейт)→qa; worktree-reuse на retry; recovery/checkpoint протестированы (4/4).
- Multiplayer: Tiptap+Yjs+Hocuspocus (doc = `ws:{workspaceId}:{slug}`), y-indexeddb оффлайн; two-instance GUI E2E 3/3.

## ОСТАВШИЕСЯ ЗАДАЧИ (приоритет)

1. **Закоммитить незакоммиченное** (выше) + полный прогон с фиксацией цифр.
2. **Живая верификация автосъёмки** в Studio (инструкция выше) — главная незакрытая фича.
3. Пересобрать установщик (`pnpm --filter @nexus/desktop package:win`) — в текущем exe НЕТ автосъёмки.
4. Автогенерация субтитров: `pip install faster-whisper` → мост `transcribeStatus()` уже определяет.
5. Двухмашинная приёмка (docs/TWO-PC-GUIDE.md) — нужен второй ПК.
6. Kanban-доска UI (kind есть, рендера нет); git-merge UI для worktree-веток (хелперы есть).
7. Долгоживущий запуск агентов: resume-сессии + heartbeat (сейчас timeout убивает).

## ЦИФРЫ ДЛЯ ОТЧЁТА (после прогона обновить)

~160+ npm-тестов зелёные (desktop был 71 + autodirector 5 + video-nl ~24 = ~100 в desktop; hub 39; shared 12; analyzer 47), lune 43. Установщик `apps/desktop/release/NEXUS-Setup-0.1.0-x64.exe` (148 МБ, устарел — без автосъёмки). Правило проекта: никаких заявлений без теста/артефакта.
