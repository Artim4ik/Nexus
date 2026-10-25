# NEXUS — Полный Handoff для новой AI-сессии

Дата: 2026-10-25 · Репозиторий: `E:\Nexus` (git, ветка main) · Версия 0.1.0

Этот документ — единая точка входа. Прочитай его целиком перед любыми изменениями.

---

## 1. Что это за проект

NEXUS — «Collaborative AI Developer OS» для Roblox-команд (Windows-приложение): нативная оркестрация AI-агентов (Claude Code / Codex CLI), self-hosted хаб для двух машин, Roblox LiveOps (retention-воронки → расследования → safe-fix), Visual Brain (граф Luau-кода), генератор UI из скриншотов, локальная видеостудия, Second Brain с мультиплеерным редактированием.

Текущий статус и границы проверок — в `docs/STATUS.md`. **Правило проекта: не выдавать симуляции за работающие фичи; каждое утверждение о работоспособности должно иметь тест или артефакт.**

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

Установщик `apps/desktop/release/NEXUS-Setup-0.1.0-x64.exe` есть на диске. В проверке документации он не пересобирался и не запускался; GUI E2E использует существующий `out/`.

## 4. Текущее состояние тестов (проверено 2026-10-25)

Все запрошенные команды запущены заново. Полный вывод и exit codes: [verification/2026-10-25](verification/2026-10-25/README.md). **Полный зелёный прогон не подтверждён:** desktop завершился с exit 1.

| Сьют | Фактический результат |
|---|---|
| packages/shared | **12 passed**, exit 0 |
| packages/luau-analyzer | **47 passed**, exit 0 |
| apps/hub (unit + embedded-PG REST + two-client E2E) | **39 passed**, exit 0 при повторном полном запуске |
| apps/desktop | **70 passed, 1 failed; 18 unhandled errors**, exit 1 |
| desktop, повтор с `--reporter=verbose` | **70 passed, 1 failed; 17 unhandled errors**, exit 1 |
| roblox telemetry (Lune) | events **21/21**, client **7/7**, server **15/15**, все exit 0 |
| desktop `tsc --noEmit -p tsconfig.json` | exit 0, без диагностик; проверка повторена |

Итого по одному полному запуску каждого Vitest-пакета: **168 passed, 1 failed**, плюс необработанные desktop-ошибки; Lune — **43 passed**. Повторные запуски в сумму не включены.

Подробный desktop-отчёт подтверждает: GUI E2E **6/6**, two-instance GUI E2E **3/3**, orchestrator lifecycle **3/3**, recovery **4/4** по assertions, video-nl **17/17**, live Studio stdio **3/3**. Recovery при этом оставляет необработанные ошибки закрытой SQLite-сессии: считать его полностью зелёным нельзя. Live video-NL — **1 passed, 1 failed**: Claude вернул клипы, но формат остался `landscape` вместо `tiktok`.

Hub больше не требует Docker для REST/two-client интеграций: используется embedded PostgreSQL. Отдельный integration-блок в `tests/sync.test.ts` всё ещё требует `HUB_TEST_DATABASE_URL`; без переменной он не исполняется и не входит в подтверждённое покрытие. Первые hub-попытки упали на sandbox WAL permissions и Windows `EBUSY` при очистке; они тоже сохранены.

Проверялось рабочее дерево с чужими незакоммиченными правками. Это не проверка чистого checkout или установщика. Перечень систем и границы доказательств — в [STATUS.md](STATUS.md).

## 5. Критические грабли среды (НЕ повторяй эти ошибки)

1. **pnpm 12 блокирует postinstall-скрипты.** Любой новый нативный пакет → `ERR_PNPM_IGNORED_BUILDS`, exit 1, пустой node_modules. Лечится: `pnpm approve-builds <pkg> --all` + добавить пакет в `pnpm.onlyBuiltDependencies` в корневом `package.json` (уже там: esbuild, electron-winstaller, better-sqlite3, electron, embedded-postgres, @embedded-postgres/windows-x64).
2. **Hub-тесты могут запускать embedded PostgreSQL без Docker.** Текущее состояние Docker-демона здесь не проверялось. Бинарники embedded-postgres находятся в `node_modules/.pnpm/@embedded-postgres+windows-x64@18.4.0-beta.17/.../native/bin/{initdb,pg_ctl,postgres}.exe`.
3. **Возможности ffmpeg зависят от выбранной сборки.** В свежем подробном прогоне resolver сообщил `encoder: libx264`, `canBurnCaptions: true`; старое утверждение об обязательном отсутствии этих возможностей устарело. Модуль `electron/video/ffmpeg.ts` определяет возможности; используй `videoEncodeArgs(encoder)` вместо хардкода.
4. **Не считать старую ошибку `model concurrency limit exceeded` текущим замером лимитов.** В этой проверке subagents не запускались; при параллельной работе проверяй актуальное состояние среды и репозитория.
5. **Windows shell:true** спавнит внуков — убивать только через `killTree()` (taskkill /T /F) из `electron/agents/types.ts`, иначе «cancel» не работает.
6. **Escaping в Bash-heredoc/python -c ломает бэкслеши** (`\s` → `s` в регэкспах, это уже вызывало баг). Патчи файлов — только через Write/Edit-инструменты или patch-файлом через Write.
7. **drizzle sqlite json-колонки** должны соответствовать SQL-именам: используй явное имя `json<T>('col_name')`. Прежние ошибки tsc больше не воспроизводятся указанной в §4 командой.
8. **fast-jwt v6:** `createVerifier({ key: SECRET })` — строкой; дженерик у него — тип токена, не payload.
9. **lune через aftman:** `roblox/nexus-telemetry/aftman.toml` пиннит `lune-org/lune@0.8.9`; без него aftman выдаёт ошибку «Invalid Tool ID».
10. **vitest ≠ playwright-ассерты:** `toBeVisible` недоступен — только `locator.waitFor({state:'visible'})`.
11. Hub `JWT_SECRET` без env — dev-фолбэк с warning'ом (это норма для локалки).
12. **Параллельный агент работает в этом же репо.** Перед правками `git status` + `git log --oneline -3`; его незакоммиченные файлы не трогать (см. §6).

## 6. Незавершённое / известные проблемы

### Закрыто / снято с TODO

- ~~K1: падения events-тестов~~ — свежий Lune-прогон зелёный (§4).
- ~~K2: прежние ошибки desktop tsc~~ — указанная команда typecheck проходит; полный `pnpm typecheck` здесь не запускался.
- ~~K3: sync только «в полёте»~~ — реализация outbox/cache, shared records, patches, events и fallback на `ws` присутствует; hub и GUI multiplayer проверены в пределах §4. Чужие текущие правки всё равно не трогать.
- ~~Написать Playwright E2E и two-instance GUI приёмку~~ — обе проверки уже есть и выполнены. Shared-record GUI-тест публикует запись через API, а не запускает реального агента.
- ~~Написать embedded-PG helper для hub REST-интеграции~~ — helper есть; отдельный sync integration-блок остаётся env-gated.
- ~~Считать vision-путь совсем непроверенным~~ — на диске есть [результат реального Codex vision probe](../apps/desktop/tests/vision-live-probe.result.txt). Это ранее записанный результат, не свежий запуск в этой проверке документации.
- ~~Обновить STATUS и README~~ — обновлены вместе с этим handoff, с сохранённым выводом команд.

### TODO (приоритизировано)

1. **Восстановить зелёный desktop-прогон:** live video-NL не применяет вертикальный формат; recovery оставляет unhandled SQLite rejections после закрытия БД. Затем повторить полный Vitest и typecheck. В этой задаче код/тесты не менялись.
2. **Выполнить gated sync integration** с `HUB_TEST_DATABASE_URL` на отдельной тестовой БД: обычная команда этот блок не покрыла.
3. **Две физические машины и реальные обрывы сети:** проверить по [TWO-PC-GUIDE.md](TWO-PC-GUIDE.md). Same-machine two-instance GUI уже пройден, но не заменяет эту приёмку. Отдельно нужен live-agent → shared task/patch → GUI напарника сценарий.
4. **Свежая vision-приёмка через GUI:** screenshot → реальный агент → schema-valid дерево; существующий probe-артефакт не доказывает весь GUI-путь.
5. **Транскрипция:** availability probe faster-whisper и импорт SRT есть; обработка аудио и Auto-captions UI остаются задачей. Установка пакета сама по себе не доказывает готовность функции.
6. **Kanban-доска:** `kanban` есть как тип документа, но используется текстовый редактор.
7. **Git merge UI** для `nexus/task-*`: `mergeWorktree` есть, UI отсутствует.
8. Опционально: Open Cloud Analytics sync, macOS/Linux-сборка, код-подпись установщика, in-app редактор ролей участников. Сборка и установщик в этом прогоне не проверялись.

## 7. Что уже сделано и проверено (краткая история)

- `e9e45dd` — фундамент: монорепо, shared-протокол, SQLite (drizzle+миграции), адаптеры агентов, оркестратор, hub, Luau-анализатор — все с тестами.
- `8028c28` — экраны приложения, установщик NSIS, телеметрия, project skills и docs. Текущие счётчики — в §4.
- `f708d96` — редизайн UI: слоистая тёмная тема, индиго-фиолетовые градиенты, KPI-карточки, анимации.
- `d6cac6e` (агент) — local-first LiveOps без БД, менеджер skills/prompts/hooks, one-click AI-диагностика, расширенная таксономия телеметрии.
- `1c60d62` — Second Brain мультиплеер: Tiptap+Hocuspocus+JWT, y-indexeddb оффлайн-кэш, presence-чипы, markdown-bootstrap с XSS-экранированием, textarea-fallback.
- Свежая проверка 2026-10-25 — результаты в §4; embedded-postgres helper уже реализован. История коммитов не заменяет свежую проверку.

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
