# NEXUS — Полный Handoff для новой AI-сессии

Дата: 2026-10-25 · Репозиторий: `E:\Nexus` (git, ветка main) · Версия 0.1.0

Этот документ — единая точка входа. Прочитай его целиком перед любыми изменениями.

---

## 1. Что это за проект

NEXUS — «Collaborative AI Developer OS» для Roblox-команд (Windows-приложение): нативная оркестрация AI-агентов (Claude Code / Codex CLI), self-hosted хаб для двух машин, Roblox LiveOps (retention-воронки → расследования → safe-fix), Visual Brain (граф Luau-кода), генератор UI из скриншотов, локальная видеостудия, Second Brain с мультиплеерным редактированием.

ТЗ — исходный prompt — воспроизведён в `docs/STATUS.md` контексте; честный статус — там же. **Правило проекта: не выдавать симуляции за работающие фичи; каждое утверждение о работоспособности должно иметь тест или артефакт.**

## 2. Структура монорепо (pnpm, node-linker=hoisted)

| Путь | Что это |
|---|---|
| `apps/desktop` | Electron 45 + React 19 + TS 5.9 + Tailwind 4 (electron-vite 6). Движки в `electron/{agents,orchestrator,mcp,video,uigen,db}`, UI в `src/views` (11 экранов), IPC-контракт в `shared/ipc.ts` |
| `apps/hub` | Fastify 5 + PostgreSQL (Drizzle) + Hocuspocus. REST :8787, collab WS :8788. Миграции `drizzle/` |
| `packages/shared` | Zod-схемы + чистая логика (funnel, task graph, edit safety, UI trees, timelines) |
| `packages/luau-analyzer` | Статический анализатор Luau (requires, RemoteEvents, DataStore, аналитика) |
| `roblox/nexus-telemetry` | Luau-пакет телеметрии (тесты через Lune) |
| `skills/` | 9 SKILL.md плейбуков (nexus-*) |
| `docs/` | SETUP, TWO-PC-GUIDE, STATUS, HANDOFF (этот файл) |

## 3. Как запускать (проверенные команды)

```bash
cd E:\Nexus
pnpm install                       # при ERR_PNPM_IGNORED_BUILDS см. §5
pnpm -r test                       # все vitest-сьюты
pnpm --filter @nexus/desktop dev   # приложение с HMR
pnpm --filter @nexus/desktop package:win   # NSIS-установщик → apps/desktop/release/
cd apps/hub && pnpm dev            # хаб (нужен PostgreSQL)
cd roblox/nexus-telemetry && lune run tests/client.test.luau   # и events/server
cd apps/desktop && npx vitest run tests/e2e-app.test.ts        # требует build (out/)
```

Установщик: `apps/desktop/release/NEXUS-Setup-0.1.0-x64.exe` (пересобран 2026-10-25 02:00, включает коллаб-редактор и local-LiveOps; smoke PASS).

## 4. Текущее состояние тестов (проверено 2026-10-25)

| Сьют | Статус |
|---|---|
| packages/shared | **12/12** ✅ |
| packages/luau-analyzer | **47/47** ✅ |
| apps/hub (unit) | **16/16** ✅ (+1 integration-сьют скипается без `HUB_TEST_DATABASE_URL`) |
| apps/desktop (включая Playwright e2e 6, collab 4, local-liveops 4 агента) | **39/39** ✅ |
| roblox telemetry (lune) | client **7/7**, server **15/15** ✅, events **⚠️ 2 проверки УПАЛИ** (см. §6-K1) |
| apps/hub integration (embedded-PG) | **11/11** ✅ — автоматически поднимает встроенный PostgreSQL, Docker не нужен |

Итого зелёных: 114 npm-тестов + 22 lune-проверки; 2 lune-проверки красные (зона параллельного агента).

## 5. Критические грабли среды (НЕ повторяй эти ошибки)

1. **pnpm 12 блокирует postinstall-скрипты.** Любой новый нативный пакет → `ERR_PNPM_IGNORED_BUILDS`, exit 1, пустой node_modules. Лечится: `pnpm approve-builds <pkg> --all` + добавить пакет в `pnpm.onlyBuiltDependencies` в корневом `package.json` (уже там: esbuild, electron-winstaller, better-sqlite3, electron, embedded-postgres, @embedded-postgres/windows-x64).
2. **Docker-демона НЕТ** (только CLI). PostgreSQL для hub-тестов — embedded-postgres: бинарники в `node_modules/.pnpm/@embedded-postgres+windows-x64@18.4.0-beta.17/.../native/bin/{initdb,pg_ctl,postgres}.exe`.
3. **ffmpeg на машине кривой:** PATH-сборка древняя (2013, нет testsrc2), CapCut-сборка без libx264/libass. Модуль `electron/video/ffmpeg.ts` сам выбирает лучшую сборку (скоринг фильтров) и определяет энкодер; субтитры без libass уходят .srt-сайдкаром. НИКОГДА не хардкодь `libx264` — используй `videoEncodeArgs(encoder)`.
4. **Параллельные subagents НЕ работают** — «model concurrency limit exceeded». Только последовательные Agent-вызовы.
5. **Windows shell:true** спавнит внуков — убивать только через `killTree()` (taskkill /T /F) из `electron/agents/types.ts`, иначе «cancel» не работает.
6. **Escaping в Bash-heredoc/python -c ломает бэкслеши** (`\s` → `s` в регэкспах, это уже вызывало баг). Патчи файлов — только через Write/Edit-инструменты или patch-файлом через Write.
7. **drizzle sqlite json-колонки** обязаны иметь явное имя: `json<T>('col_name')` — иначе camelCase-колонка ≠ snake_case SQL и в рантайме «no such column». Агент сейчас сломал это в 2 местах (§6-K2).
8. **fast-jwt v6:** `createVerifier({ key: SECRET })` — строкой; дженерик у него — тип токена, не payload.
9. **lune через aftman:** `roblox/nexus-telemetry/aftman.toml` пиннит `lune-org/lune@0.8.9`; без него aftman выдаёт ошибку «Invalid Tool ID».
10. **vitest ≠ playwright-ассерты:** `toBeVisible` недоступен — только `locator.waitFor({state:'visible'})`.
11. Hub `JWT_SECRET` без env — dev-фолбэк с warning'ом (это норма для локалки).
12. **Параллельный агент работает в этом же репо.** Перед правками `git status` + `git log --oneline -3`; его незакоммиченные файлы не трогать (см. §6).

## 6. Незавершённое / известные проблемы

### Зона параллельного агента (в полёте, НЕ трогать без его завершения)
- **K1. `roblox/nexus-telemetry/tests/events.test.luau` — 2 проверки упали.** Агент менял таксономию событий (AutoInstrument, deep-action). Причина — рассинхрон реестра событий и теста. Чинить ТОЛЬКО если агент закончил и не чинит сам.
- **K2. `apps/desktop/electron/db/schema.ts:146,162` — 2 ошибки tsc** (`json()` без имени колонки, см. граблю №7). Рантайм работает (electron-vite не тайпчекает), но `pnpm typecheck` красный. Тоже его незакоммит.
- **K3. Hub в полёте:** незакоммичены `src/routes/sync.ts`, `src/ws/events.ts`, `tests/sync.test.ts`, миграция `drizzle/0001_thick_leech.sql` — фича синхронизации. Hub-тесты при этом 16/16 зелёные.

### TODO (приоритизировано)

1. ~~Пересобрать установщик~~ — ✅ выполнено 2026-10-25 (включает коллаб-редактор).
2. ~~Раскрыть gated hub-интеграционные сьюты~~ — ✅ выполнено (коммит 67a2eb4): `tests/integration.test.ts` сам поднимает embedded-postgres, 11/11; попутно исправлен обработчик pg-ошибок в `app.ts` (unwrap DrizzleQueryError.cause → 409) — правка в НЕЗАКОММИЧЕННОМ app.ts агента, закоммитится вместе с его работой.
3. **Довести/проверить K1–K3** после того, как параллельный агент закоммитится (или спросить пользователя, если он завис).
4. **Двухмашинная приёмка мультиплеера** (нужен человек + вторая машина): hub по `docs/TWO-PC-GUIDE.md`, обе машины в один workspace, Second Brain → один документ → реальное совместное редактирование + presence-чипы. Код готов и юнит-протестирован, живой прогон не выполнялся.
5. **Vision-генерация UI end-to-end**: реальный скриншот → `analyzeWithVision` через реальный `claude` CLI → schema-valid дерево. Сейчас протестированы только парсер JSON и локальный анализатор (fallback). Кнопка «Vision agent» в UI Generator.
6. **Транскрипция**: `pip install faster-whisper` → `video:transcribeStatus` вернёт available → добавить в Video Studio кнопку «Auto-captions» (сейчас только импорт .srt). Мост `electron/video/ffmpeg.ts::transcribeStatus` готов.
7. **Kanban-доска**: kind 'kanban' есть в схеме docs, UI-доски нет (Second Brain создаёт такие документы, но рисует их как текст).
8. **Git merge UI** для worktree-веток `nexus/task-*`: хелперы в `electron/orchestrator/worktree.ts` есть (`mergeWorktree`), UI не сделан (сейчас вручную `git merge`).
9. **Обновить docs/STATUS.md**: там ещё старые цифры (133 теста) и нет local-LiveOps/skills-менеджера/коллаб-редактора/e2e.
10. Опционально: Open Cloud Analytics sync, macOS/Linux-сборка, код-подпись установщика, in-app редактор ролей участников.

## 7. Что уже сделано и проверено (краткая история)

- `e9e45dd` — фундамент: монорепо, shared-протокол, SQLite (drizzle+миграции), адаптеры агентов, оркестратор, hub, Luau-анализатор — все с тестами.
- `8028c28` — полный функционал: 11 экранов, установщик NSIS, телеметрия (41 lune), 9 skills, docs. 133 теста.
- `f708d96` — редизайн UI: слоистая тёмная тема, индиго-фиолетовые градиенты, KPI-карточки, анимации; визуальная проверка скриншотом 8/10 + доводка контраста.
- `d6cac6e` (агент) — local-first LiveOps без БД, менеджер skills/prompts/hooks, one-click AI-диагностика, расширенная таксономия телеметрии.
- `1c60d62` — Second Brain мультиплеер: Tiptap+Hocuspocus+JWT, y-indexeddb оффлайн-кэш, presence-чипы, markdown-bootstrap с XSS-экранированием, textarea-fallback.
- (+ сейчас) — Playwright e2e 6/6; embedded-postgres установлен (бинарники на месте, helper не написан).

Ключевые проверенные механики: safe-edit Studio (snapshot→classify→confirm→apply→rollback→drift-детект, in-process MCP-сервер), оркестратор (цепочка research→implementation(worktree, гейт)→qa, checkout не тронут), видео (реальные ffmpeg-циклы: синтез→probe→сцены→экспорт 1080×1920), discovery реальных CLI (claude 2.1.295, codex 0.163.0).

## 8. Правила работы (память проекта)

- Сначала `git status`/`git log` — проверить, что делает параллельный агент; его файлы не трогать; последовательные subagents только.
- Каждая фича — с тестами; после фичи: `pnpm -r test` + typecheck + electron-vite build + smoke-launch.
- Git-коммиты после каждого завершённого куска (user.name "NEXUS Build").
- Врать о статусе нельзя: если что-то не проверено — это явно фиксируется как непроверенное.

## 9. Knowledge / MCP / Graphify — handoff (branch `feature/knowledge-mcp`, worktree `E:\Nexus-knowledge`)

Commits (oldest → newest): `0b817e3` index + stdio MCP · `b07706b` app wiring + Connected Folders · `9b0c844` external clients + HTTP · `5244c1e` Graphify · `0c1100c` prompt registry + classes + DOCX · `ae0cf49` merge main · `f1527aa` Hub sharing + SyncService deletion fix · `2c4fa0f` graph build queue · packaged e2e · docs.

Where things are: `electron/knowledge/*` (store, indexer, policy, docx, prompt-registry, share), `electron/graphify/*`, `electron/mcp/nexus-{server,stdio,http}.ts`, `electron/main/{knowledge-service,mcp-clients}.ts`, `src/views/ConnectedFolders.tsx`, `src/components/{GraphifyPanel,AgentPrompts}.tsx`. Docs: `ARCHITECTURE.md`, `MCP.md`, `GRAPHIFY.md`, `AGENT_HARNESS.md`.

Environment gotchas:
- Graphify dev venv: `%LOCALAPPDATA%\NEXUS-dev\graphify-venv` (inside the Claude desktop sandbox this is redirected under `...\Packages\Claude_*\LocalCache\Local\`). Tests use `NEXUS_GRAPHIFY_VENV` or that default and skip if absent.
- MCP stdio tests run the TS entry through `apps/hub/node_modules/tsx`.
- Opt-in model-calling tests: `NEXUS_E2E_AGENTS=1` (uses the local Claude Code login).
- Rebuild before app e2e: `npx electron-vite build`; packaged test needs `npx electron-builder --win nsis`.
- Windows releases temp dirs a few seconds after Electron exits — tests retry cleanup.

Next steps, in order: merge this branch into `main` once the other session commits its in-flight `ipc.ts` (`sync` types) · publish Graphify snapshots as `graph_snapshot` · PDF text (needs a parser dependency decision) · task/artifact MCP tools on top of the orchestrator · real two-PC check.
