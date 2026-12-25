# Настройки

Настройки лежат в `.archon/packs/malinindev.engineering-workflows.yaml` в основной рабочей копии репозитория. Файл создаёт `/setup-repo`, дальше его можно править руками. Для одного запуска настройку меняет флаг `--input имя=значение`.

Все настройки необязательны. Но без `commit_checks` и `final_checks` автор сам ищет линтер и типы проекта, а без `qa_start_command` или `qa_apps` проверки в браузере не будет.

Если вы сохранили настройки только у себя, файл не попадёт в git: он скрыт в `.git/info/exclude`, а в каждый запуск его копирует `worktree.copyFiles` из `.archon/config.yaml`.

## Пример

```yaml
settings:
  doc_language: Russian
  approve_spec: false
  commit_checks: >-
    TURBO_SCM_BASE=origin/$BASE_BRANCH pnpm turbo run lint check-types --affected
  final_checks: >-
    set -o pipefail; TURBO_SCM_BASE=origin/$BASE_BRANCH pnpm turbo run lint format check-types --affected
    && pnpm knip
    && git diff -z --name-only --diff-filter=d origin/$BASE_BRANCH...HEAD -- '*.test.ts' '*.test.tsx'
    | xargs -0 -r pnpm vitest run
  qa_start_command: pnpm --filter web dev --port $PORT
  qa_login_test: |
    await page.goto('/login');
    await page.getByLabel('Email').fill(process.env.QA_EMAIL ?? '');
    await page.getByLabel('Password').fill(process.env.QA_PASSWORD ?? '');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  review_bots: |
    chatgpt-codex-connector[bot]: gh pr comment {number} --body '@codex review'
```

Несколько приложений вместо `qa_start_command`:

```yaml
settings:
  qa_apps: |
    - name: admin
      paths: [apps/admin/]
      start: pnpm --filter admin dev --port $PORT
    - name: shop
      paths: [apps/shop/]
      start: pnpm --filter shop dev --port $PORT
```

## Согласования и язык

| Настройка | По умолчанию | Что делает |
| --- | --- | --- |
| `approve_brief`, `approve_spec` | `true` | Ждать ли, пока вы утвердите бриф и спецификацию. Если выключить обе, `/feature` дойдёт до PR сам |
| `doc_language` | язык задачи | Язык брифа, спецификации и плана. Описания PR и отчёт всегда на английском |
| `title_language` | как в истории базовой ветки | Язык заголовков PR и документов. Если пусто, заголовки документов на `doc_language` |
| `stack` | `auto` | Делить ли работу на несколько PR. `auto`: когда изменение больше примерно 750 строк. Ещё есть `always` и `never` |
| `max_returns` | `2` | Сколько раз Engineering может вернуть задачу в Specification |

## Проверки

| Настройка | Когда запускается | Что туда писать |
| --- | --- | --- |
| `final_checks` | Один раз перед ревью PR | Всё, что CI проверяет кроме тестов: линтер, формат, типы, мёртвый код. Плюс тесты из файлов, которые изменила ветка |
| `commit_checks` | Один раз после ревью, если были правки, и один раз после исправлений по итогам проверки в браузере | Линтер и типы затронутых пакетов. Считайте от `origin/$BASE_BRANCH`, а не от последнего коммита |
| `advisory_checks` | Один раз перед ревью PR | Проверка, которая советует, но не блокирует, например проверка с моделью. `$PR_BASE` — коммит, на котором стоит PR |
| `start_checks` | Только в `/setup-repo` | Что ещё должно работать на машине, по команде в строке. Например `pnpm exec ampli pull --help` |
| `publish_gates` | Только в `/setup-repo` | Для каждого хука, который может запретить push: какая команда из `final_checks` или `advisory_checks` находит то же самое заранее. Заполняет `/setup-repo` |

**Не ставьте сюда полные наборы тестов**, особенно браузерные. Их запускает CI на нескольких машинах сразу, а на одной это могут быть часы. Если задача сломала чужой тест, CI это покажет, и автор починит.

**Проверка должна падать, когда что-то нашла.** Некоторые инструменты выходят с кодом 0 в любом случае, и такая проверка всегда считалась бы пройденной. `/setup-repo` находит их и оборачивает команду.

Проверки идут в том же окружении, из которого начат запуск. Профиль shell заново не читается.

### `publish_gates`

Одна запись на хук, через запятую: `<id>=<слова проверки>` или `<id>=none`, если хук ничего не останавливает. Проверка должна быть в `final_checks` или `advisory_checks`.

`id` — это `git-pre-commit`, `git-pre-push`, а для хуков Claude Code и Codex `claude-pretooluse:<хеш>` и `codex-pretooluse:<хеш>`. Хеш — первые 8 знаков SHA-256 команды хука, а если команды нет, его настроек в компактном JSON. Пример: `claude-pretooluse:1a2b3c4d=pnpm check-rules`. Если хук забыт, `/setup-repo` назовёт его `id`.

## Проверка в браузере

Как она проходит, описано [отдельно](qa.md).

| Настройка | По умолчанию | Что делает |
| --- | --- | --- |
| `qa_start_command` | | Запускает приложение на `$PORT` |
| `qa_ready_path` | `/` | Путь, который отвечает, когда приложение запустилось |
| `qa_apps` | | Список приложений вместо `qa_start_command`: `name`, `paths`, `start`, `ready`. Запускаются те, чьи файлы меняет задача, а если таких нет, все |
| `qa_seed_command` | | Создаёт данные перед каждой проверкой, до 5 минут |
| `qa_login_test` | вход не нужен | Как войти: тело теста Playwright |
| `qa_users` | один тестер | Тестовые аккаунты. Строка на тестера, до трёх строк. Через запятую можно добавить второго пользователя, тогда он нужен во всех строках. Аккаунты не повторяются |
| `qa_fixtures` | | Папки с тестовыми файлами через запятую, от корня репозитория. Берутся первые 200 файлов, без скрытых и символических ссылок |
| `qa_devices` | `desktop` | `desktop` или `desktop,mobile` |

## Боты, MCP и хуки

| Настройка | Что делает |
| --- | --- |
| `review_bots` | Каких ботов просить о ревью после каждого из первых трёх push. Строка на бота: `<логин>: <команда>`, `{number}` — номер PR |
| `required_mcp` | MCP-серверы, без которых задачи проекта не сделать. Строка на сервер: `<сервер>: <запрос только на чтение>`. Запрос делает только `/setup-repo` |
| `on_brief_approved` и другие | Ваш скрипт на событие, см. [хуки](integrations.md#хуки) |

## Рабочая копия запуска

Каждый запуск работает в свежей копии базовой ветки, без `node_modules` и файлов из `.gitignore`. Поэтому `/setup-repo` пишет ещё и `.archon/config.yaml`: `worktree.postCreate` ставит зависимости, `worktree.copyFiles` копирует локальные `.env`. Базовую ветку задаёт `worktree.baseBranch`, иначе это ветка по умолчанию.

Запуски начинайте из основной рабочей копии: в git worktree файла настроек нет. Скиллы делают это сами.

Если приложению нужен бэкенд, который вы поднимаете отдельно, он должен работать всё время задачи. Такие задачи запускайте по одной.

## Номер задачи

Если дать номер из трекера (`/engineer ABC-123`), ветка называется по правилам из `AGENTS.md` проекта, а без них `feature/abc-123-…`. В заголовок PR номер ставится так, как принято в истории базовой ветки.

## Модели

Шаг называет роль, а не модель. Модель роли меняется в `.archon/config.yaml` (`aliases:`) или командой `archon ai alias set`.

| Роль | По умолчанию | Что делает |
| --- | --- | --- |
| `@ew-author` | Opus | Бриф, требования, правки спецификации |
| `@ew-architect` | Opus | Архитектура и план |
| `@ew-builder` | Sonnet | Автор: весь код, исправления, публикация |
| `@ew-assistant` | Sonnet | Ревью документа, данные из плана, текст отчёта |
| `@ew-qa` | Sonnet | Тестеры |

Codex работает на модели из своих настроек, revmux на моделях своих профилей. Профили и правила ревью проекта лежат в `.revmux/`. Они берутся из коммита, на котором начался запуск, поэтому ветка не может изменить правила, по которым её проверяют.

## Настройки, которые больше ничего не делают

`approve_plan` (с 0.10.0), `verify_command`, `integration_command` и `qa_login` (с 0.12.0), `check_rounds` (с 0.13.0), `review_rounds` и `plan_review_rounds` (с 0.18.0). Старые файлы с ними работают. `/setup-repo` предложит замену или удаление.
