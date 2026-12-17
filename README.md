# engineering-workflows

Задача на входе, проверенный pull request на выходе. Набор workflow для [Archon](https://archon.diy), который проводит задачу через три этапа:

- **Discovery** — исследует проблему и пишет бриф;
- **Specification** — пишет спецификацию с требованиями и высокоуровневой архитектурой;
- **Engineering** — планирует, реализует по подзадачам, независимо проверяет и открывает PR или стек PR.

Человек участвует в трёх согласованиях: бриф, спецификация и план. Каждое можно выключить.

Своего кода здесь мало. Работу делают готовые инструменты:

- [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin) пишет спецификацию, план и код, открывает PR и доводит его до зелёного CI;
- [revmux](https://github.com/umputun/revmux) проводит ревью несколькими моделями (Claude и Codex);
- [Playwright MCP](https://github.com/microsoft/playwright-mcp) — браузер для слепого QA с видео;
- Archon исполняет всё это: шаги, паузы на согласование, повторы, хранение результатов.

Пакет связывает их в процесс и добавляет только то, чего у них нет: цепочку этапов, правила проверки и точки вызова хуков.

```mermaid
flowchart LR
    T[Задача] -->|идея или проблема| D[Discovery<br/>бриф]
    T -->|понятная фича| S[Specification<br/>спецификация]
    T -->|баг или техзадача| E[Engineering<br/>план, код, проверки]
    D -->|бриф согласован| S
    S -->|спецификация согласована| E
    E --> PR[PR или стек PR<br/>отчёт и видео]
```

## Быстрый старт

Нужны: `git`, Node 22+, [`gh`](https://cli.github.com) 2.99+ с входом, [Claude Code](https://claude.com/claude-code) 2.1.334+ и [Codex CLI](https://github.com/openai/codex) с входом, `jq`.

```bash
# 1. Один раз на машину: Archon, Bun, revmux, Playwright MCP, Compound Engineering, пакет, скиллы
git clone https://github.com/malinindev/engineering-workflows ~/.engineering-workflows
~/.engineering-workflows/toolchain/setup.sh

# 2. Один раз на репозиторий продукта: регистрация в Archon и связки этапов
~/.engineering-workflows/toolchain/setup.sh project ~/repos/my-product
```

Дальше — из Claude Code или Codex в репозитории продукта:

| Команда | Что происходит |
| --- | --- |
| `/feature Пользователи бросают длинные формы` | Вся цепочка: бриф → спецификация → план → PR, с тремя согласованиями |
| `/discovery …` | Только бриф |
| `/specify …` | Спецификация. Если задача слишком сырая, сначала сам запустит Discovery |
| `/engineer Итог показывает 36.666666 вместо 36.67` | Баг или техзадача сразу в разработку. Если у задачи есть спецификация, план строится по ней |

В Codex те же скиллы вызываются как `$feature`, `$engineer` и так далее. Скилл запускает workflow и следит за ним. На согласовании он показывает документ и передаёт ваш ответ Archon: утвердить, попросить правки или остановить. В конце даёт ссылки на PR и отчёт.

Пример живого прогона — PR в [engineering-workflows-demo](https://github.com/malinindev/engineering-workflows-demo/pulls), маленьком приложении, на котором пакет проверяется.

## Как это работает

### Этапы и задача

Задача — это **item** Archon с ключом, например `PPW-123`. Каждый этап — отдельный запуск на этом item. Итог этапа (бриф, спецификация) хранится в базе Archon как результат запуска. Следующий этап читает его оттуда (`result_of`) и стартует сам, по связке `run_ended`, которую `setup.sh project` регистрирует для репозитория.

```mermaid
sequenceDiagram
    participant H as Человек
    participant D as Discovery
    participant S as Specification
    participant E as Engineering
    H->>D: /feature задача
    D->>H: бриф на согласование
    H->>D: утвердить
    D-->>S: итог continue → старт на том же item
    S->>H: спецификация на согласование
    H->>S: утвердить
    S-->>E: итог continue → старт на том же item
    E->>H: план на согласование
    H->>E: утвердить
    E->>H: PR, отчёт, видео QA
```

- **Начать можно с любого этапа.** `target` говорит, до какого этапа идти. `/specify` останавливается на спецификации, `/feature` идёт до PR.
- **Недостаточный вход достраивается сам.** Engineering получил размытую фичу без спецификации — завершается с `needs-spec`, и Archon запускает Specification. Specification получил сырую идею — `needs-brief`, и запускается Discovery. Потом цепочка возвращается к исходному этапу.
- **Спецификация фиксируется на запуск.** Engineering берёт версию, которая была на момент старта. Правки во внешней системе на идущий запуск не влияют. Новые требования — новый запуск `/specify` на том же item.
- **Документы не коммитятся в продукт.** Бриф, спецификация и план живут в артефактах запуска и в его результате в базе Archon. Файлы хранятся 14 дней (стандартный срок Archon), результат в базе — дольше.

### Согласования

Бриф, спецификация и план показываются человеку перед продолжением. Ответы:

- **утвердить** — этап продолжается;
- **попросить правки** с текстом — документ дорабатывается, проходит независимую проверку заново и снова приходит на согласование;
- **остановить** — запуск завершается с итогом `stopped`.

Каждое согласование выключается настройкой `approve_brief`, `approve_spec`, `approve_plan` — для проекта или на один запуск. Если выключить все три, цепочка идёт без человека до PR.

Спецификация и план — один документ. Спецификацию пишет `ce-brainstorm`, высокоуровневую архитектуру добавляет отдельный шаг, `ce-plan` дописывает план в тот же документ и принимает ключевые решения спецификации как данность. Если при планировании находится способ лучше, требование правится прямо в документе с пометкой `(changed at planning: …)`, и человек видит её при согласовании плана. Если требование невыполнимо, Engineering возвращает задачу в Specification с причиной, не больше `max_returns` раз.

### Engineering

```mermaid
flowchart TD
    A[Спецификация или задача] --> R[Исследование кода<br/>вид, размер, есть ли UI]
    R -->|Small| P1[План · Sonnet]
    R -->|Medium| P2[План · Opus]
    R -->|Large| P3[План · Fable]
    P2 --> PR1[Ревью плана · revmux]
    P3 --> PR1
    PR1 --> G{approve_plan}
    P1 --> G
    G -->|да| H[Согласование плана]
    G -->|нет| U
    H --> U

    subgraph BUILD["По одной подзадаче"]
        U[ce-work: подзадача] --> B{Получилось?}
        B -->|нет| C[Решение Codex] --> U
        B -->|да| V[Проверки проекта]
        V -->|ошибка| U
        V --> SR[Ревью подзадачи · revmux]
        SR -->|замечания| U
        SR -->|чисто| N[Следующая подзадача]
    end

    N --> SIM[ce-simplify-code]

    subgraph CHECK["Проверка и доставка, раундами"]
        INT[Интеграционные проверки] --> CR[Код-ревью · revmux]
        INT --> RQ[Требования · Codex]
        INT --> TQ[Качество тестов]
        INT --> QA[Слепое QA с видео]
        CR --> VER[Вердикт<br/>судья Fable при противоречиях]
        RQ --> VER
        TQ --> VER
        QA --> VER
        VER -->|исправить| FIX[ce-work: исправления] --> INT
        VER -->|принято| SHIP[PR или стек · ce-commit-push-pr<br/>CI · ce-babysit-pr<br/>выводы · ce-compound]
        SHIP -->|код изменился| INT
    end

    SIM --> INT
    SHIP -->|готово| REP[Отчёт в PR]
```

- **Исследование** определяет вид задачи (баг, фича, техзадача), размер (Small, Medium, Large) и затрагивает ли она интерфейс. От размера зависят модель планировщика и ревью плана.
- **План** пишет `ce-plan`. Каждая подзадача (U-ID) — шаг, после которого всё собирается и тесты зелёные. Для бага первая подзадача — падающий тест, который его воспроизводит.
- **Реализация** идёт по одной подзадаче. `ce-work` делает подзадачу и коммитит её. Затем проверки проекта, затем ревью revmux только этих коммитов. Следующая подзадача начинается, когда ревью чистое. Если реализатор застрял или требование невыполнимо, решение принимает Codex. Изменение требования записывается в документ с пометкой `(changed at implementation: …)` и попадает в отчёт. Остановки нет.
- **Проверка всей задачи** идёт на одном commit, в несколько независимых сторон сразу: код-ревью revmux (Claude и Codex), проверка требований (Codex), качество тестов, слепое QA. Противоречия разбирает независимый судья. Нельзя принять работу, если упали проверки проекта, ревью не завершилось, сценарий QA не прошёл или тест ослаблен.
- **Доставка.** `ce-commit-push-pr` открывает PR или стек PR. Large и нарезанные на слайсы Medium уходят стеком через `gh stack`. `ce-babysit-pr` доводит CI и замечания ботов до зелёного, `ce-compound` сохраняет выводы. Если после проверки код изменился, проверка повторяется на новом commit.
- **Отчёт** — `report.md` в артефактах и комментарий к PR. В нём что сделано, как проверено, отклонения от плана и что осталось человеку.

У каждого цикла есть предел: `review_rounds` для подзадачи и плана, `check_rounds` для проверки всей задачи, `max_returns` для возвратов в спецификацию. Если предел исчерпан, запуск завершается с итогом `blocked`. Причина видна в `archon workflow attention` и в итоге запуска.

### Слепое QA

QA-агент не видит код. У него нет инструментов для файлов и оболочки, только браузер (Playwright MCP). Опасные инструменты браузера, например запуск произвольного кода, отключены. Он получает адрес приложения и приёмочные сценарии, зафиксированные при утверждении плана. На каждый сценарий он записывает видео и делает скриншот. Видео прикладываются к PR.

Приложение запускает команда проекта `qa_start_command` на свободном порту `$PORT`. Если задача меняет интерфейс, а команда не задана, запуск завершается с `blocked`: проверить UI нечем, и это видно сразу, а не пропускается молча.

### Где смотреть результаты

```bash
archon workflow runs --item PPW-123                 # все запуски задачи
archon workflow get <run-id>                         # итог и статус
archon workflow artifacts <run-id>                   # файлы запуска
archon workflow artifacts <run-id> doc.md            # спецификация с планом
archon workflow artifacts <run-id> report.md         # отчёт
archon workflow attention                            # что ждёт человека
archon workflow resume <run-id>                      # продолжить после сбоя
```

Веб-консоль Archon (`archon serve`) показывает то же самое.

## Настройки проекта

Все настройки необязательны. Проект меняет их файлом `.archon/packs/malinindev.engineering-workflows.yaml` в git. Один запуск — флагом `--input имя=значение`.

| Настройка | По умолчанию | Что делает |
| --- | --- | --- |
| `approve_brief`, `approve_spec`, `approve_plan` | `true` | Согласование человеком |
| `verify_command` | — | Быстрые проверки после каждой подзадачи: типы, линтер, связанные тесты |
| `integration_command` | `verify_command` | Полные проверки перед независимой проверкой и после каждого изменения |
| `qa_start_command` | — | Запускает приложение на `$PORT` для слепого QA |
| `qa_ready_path` | `/` | Путь, ответ которого означает «приложение запустилось» |
| `stack` | `auto` | `auto`: Large и нарезанный план — стеком; `always`; `never` |
| `review_rounds` | `3` | Кругов ревью на подзадачу и на план |
| `check_rounds` | `3` | Раундов проверки и доставки всей задачи |
| `max_returns` | `2` | Возвратов из Engineering в Specification |
| `on_brief_approved` и другие хуки | — | Путь к исполняемому файлу хука, см. ниже |

```yaml
# .archon/packs/malinindev.engineering-workflows.yaml
settings:
  approve_spec: false
  verify_command: pnpm lint && pnpm vitest related --run
  integration_command: pnpm check-types && pnpm lint && pnpm test
  qa_start_command: pnpm --filter web dev --port $PORT
  on_plan_approved: .archon/hooks/publish-plan.sh
```

Базовая ветка PR — базовая ветка проекта в Archon: `worktree.baseBranch` в `.archon/config.yaml` или ветка по умолчанию. Зависимости в рабочей копии запуска ставятся штатно, через `worktree.copyFiles` или `worktree.postCreate` в `.archon/config.yaml` проекта.

### Модели

Каждый шаг называет роль, а не модель. Проект переопределяет роль в `.archon/config.yaml` (`aliases:`) или командой `archon ai alias set`:

| Роль | По умолчанию | Где |
| --- | --- | --- |
| `@ew-author` | Opus | Бриф, требования |
| `@ew-architect` | Opus | Архитектура, план Medium, правки плана |
| `@ew-architect-large` | Fable | План Large |
| `@ew-planner` | Sonnet | План Small |
| `@ew-builder` | Sonnet | Реализация, исправления, упрощение |
| `@ew-assistant` | Sonnet | Исследование, ревью документа, сводка, доставка, отчёт |
| `@ew-qa` | Sonnet | Слепое QA |
| `@ew-judge` | Fable | Судья при противоречиях |

Шаги Codex (консультация, проверка требований, проверка спецификации) идут на модели по умолчанию из настроек Codex. Ревью revmux — на моделях его профилей: `focused` для подзадач, `comprehensive` для всей задачи, `ew-plan` из пакета для плана. Профили и линзы проекта лежат в его `.revmux/`. Они читаются из commit, на котором начался запуск, поэтому изменение в ветке не может переписать правила, по которым его проверяют.

### Хуки

Пакет вызывает скрипт проекта в определённых местах процесса. Что именно делать — публиковать в Linear, писать в Slack — решает проект.

| Хук | Когда |
| --- | --- |
| `on_brief_approved` | Бриф утверждён (или согласование выключено) |
| `on_spec_approved` | Спецификация утверждена |
| `on_plan_approved` | План утверждён |
| `on_qa_completed` | Один раз после последнего раунда QA |
| `on_workflow_completed` | Любой запуск Discovery, Specification или Engineering завершился, с полем `outcome` |

- **Контракт как у вебхуков GitHub Actions.** Скрипт получает путь к JSON события в `EW_EVENT_FILE`: `schema_version`, `event`, `workflow`, `outcome`, `item`, `run_id`, `artifacts_dir`, `files` (пути относительно `artifacts_dir`), `pr_urls`, `summary`, `sent_at`.
- **`on_workflow_completed` один на любой исход**, итог в поле `outcome`: `continue`, `ready`, `needs-brief`, `needs-spec`, `spec-change`, `pr-ready`, `blocked`, `stopped` или `failed`. Так устроен `workflow_run` в GitHub.
- **Скрипт берётся из commit, на котором начался запуск**, а не из рабочей копии, которую правит агент. Это защита того же рода, что `pull_request_target` в GitHub. Секреты — из `.archon/.env` проекта или `~/.archon/.env`.
- **Ошибка хука не останавливает работу.** Ненулевой код выхода, отсутствующий файл или превышение двух минут записываются предупреждением в `hooks.log` и попадают в отчёт.

```bash
#!/usr/bin/env bash
# .archon/hooks/publish-plan.sh — пример: отправить план в issue
set -euo pipefail
item=$(jq -r .item "$EW_EVENT_FILE")
plan="$(jq -r .artifacts_dir "$EW_EVENT_FILE")/$(jq -r .files.plan "$EW_EVENT_FILE")"
gh issue comment "$item" --body-file "$plan"
```

### Аналитика в Discovery

Discovery смотрит в аналитику, только если в задаче это прямо попросили. Подключение проект кладёт в `.archon/mcp/analytics.json` — конфигурация MCP-серверов в формате Claude Code. Шаг Archon не видит MCP, которые вы настроили у себя в Claude Code. Если аналитику попросили, а файла нет, Discovery спросит данные у человека, а не будет угадывать.

## Запуск без скиллов

Скиллы — тонкая обёртка над CLI Archon. То же самое руками:

```bash
archon workflow run malinindev/engineering-workflows:engineer --cwd . --item PPW-123 \
  --input task="Итог показывает 36.666666 вместо 36.67" --detach --json

archon workflow run malinindev/engineering-workflows:discovery --cwd . --item PPW-124 \
  --input target=engineer --input task="Пользователи бросают длинные формы" --detach --json

archon workflow wait --item PPW-124 --json          # ждать паузы или конца
archon workflow approve <run-id> --occurrence <id> --detach
archon workflow reject <run-id> "что поправить" --occurrence <id> --detach
archon workflow respond <run-id> stop "причина" --occurrence <id> --detach
```

## Устройство репозитория

```
engineering-workflows/
├── skills/                      скиллы запуска: /discovery /specify /engineer /feature
│   └── _shared/                 общая процедура «запустить и вести до конца»
├── workflows/                   пакет Archon
│   ├── archon-plugin.json       манифест: точки входа discovery, specify, engineer
│   ├── .pack/pack.yaml          настройки с умолчаниями и связки этапов
│   ├── .shared/                 общие скрипты (хуки, revmux, проверки) и профиль ревью плана
│   ├── discovery/               этап Discovery
│   ├── specify/                 этап Specification
│   ├── specify-draft/           черновик спецификации: требования, архитектура, ревью
│   ├── engineer/                этап Engineering
│   ├── engineer-research/       исследование кода и классификация
│   ├── engineer-plan/           план, ревью плана, согласование
│   ├── engineer-build/          подзадачи по одной с проверками и ревью
│   ├── engineer-check/          независимая проверка и доставка раундами, отчёт
│   ├── engineer-qa/             слепое QA с видео
│   └── engineer-ship/           PR, CI, выводы
├── tests/                       unit-тесты скриптов пакета
├── toolchain/
│   ├── versions.env             закреплённые версии
│   ├── setup.sh                 установка и подключение проекта
│   └── validate.sh              проверка репозитория без вызова моделей
├── .claude-plugin/marketplace.json  Compound Engineering, закреплённый по commit
└── .github/workflows/validate.yml   validate.sh на каждый PR
```

Archon требует плоской раскладки пакета: `<workflow>/<workflow>.yaml`. Поэтому этапы сгруппированы по имени: точка входа `engineer`, её части — `engineer-*`. В каждой папке лежат YAML со схемой шагов, `commands/` с промптами, `scripts/` и `fixtures/` для тестов на заглушках.

## Закреплённые версии

| Компонент | Версия | Где закреплено |
| --- | --- | --- |
| Archon | 0.19.0 | `toolchain/versions.env`, `compatibility` в манифесте |
| Compound Engineering | 3.41.0 | `.claude-plugin/marketplace.json`, по commit |
| revmux | 0.6.0 | `toolchain/versions.env` |
| Playwright MCP | 0.0.87 | `toolchain/versions.env` |
| Bun | 1.4.5 | `toolchain/versions.env` |

## Разработка

```bash
bun install
toolchain/validate.sh    # типы, unit-тесты, archon validate, фикстуры, имена скиллов CE, marketplace
```

`validate.sh` не вызывает моделей и запускается в CI на каждый PR. Живой прогон — в демо-проекте:

```bash
archon workflow run engineer --workflow-source ~/.engineering-workflows/workflows \
  --cwd ~/repos/engineering-workflows-demo --item DEMO-1 --input task="…"
```

## Ограничения

- **Запуск продолжается только на той машине, где начат.** Рабочая копия и артефакты лежат на её диске, так устроен Archon. Пауза на согласование держит запуск на этой машине.
- **Хуки при падении процесса.** `on_workflow_completed` вызывается и при сбое шага. Если же убит сам процесс Archon, события нет, пока запуск не продолжат через `archon workflow resume`.
- **Стеки PR требуют, чтобы в репозитории были включены stacked pull requests GitHub.** Если они недоступны, доставка откатывается на один PR и пишет об этом в отчёте.
- **Слепое QA проверяет то, что видно в браузере.** Мобильные приложения, CLI и API оно не проверяет: их поведение проверяют тесты и проверка требований.

## Лицензия

MIT
