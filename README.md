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
flowchart TD
    T([Задача]) -->|"идея или проблема<br/>/feature, /discovery"| D1
    T -->|"понятная фича<br/>/specify"| S1
    T -->|"баг или техзадача<br/>/engineer"| E1

    subgraph DISC["Discovery"]
        D1["Бриф<br/>ce-ideate"] --> DA{{"Согласование брифа"}}
        DA -->|правки| D1
    end

    subgraph SPEC["Specification"]
        S1["Спецификация<br/>требования: ce-brainstorm<br/>архитектура<br/>ревью: ce-doc-review, Codex"] --> SA{{"Согласование спецификации"}}
        SA -->|правки| S1
    end

    subgraph ENG["Engineering"]
        E1["Исследование кода"] --> E2["План: ce-plan<br/>ревью: revmux"]
        E2 --> PA{{"Согласование плана"}}
        PA -->|правки| E2
        PA -->|утвердить| E3["Реализация по подзадачам<br/>ce-work, проверки и ревью каждой"]
        E3 --> E4["Проверка всей задачи<br/>ревью, требования, тесты, слепое QA"]
        E4 -->|исправить| E5["Исправления"]
        E5 --> E4
        E4 -->|принято| E6["PR или стек PR<br/>CI, отчёт, видео QA"]
    end

    DA -->|утвердить| S1
    SA -->|утвердить| E1
    S1 -->|"возврат: идея сырая,<br/>нужен бриф"| D1
    E1 -->|"возврат: нужна<br/>спецификация"| S1
    E2 -->|"возврат: требование<br/>невыполнимо"| S1
```

Шестиугольник — согласование человеком: утвердить, попросить правки или остановить. Каждое согласование можно выключить, тогда этап идёт дальше сам. Возвраты запускают нужный этап на той же задаче, после него цепочка продолжается.

## Быстрый старт

Нужны: `git`, Node 22+, [`gh`](https://cli.github.com) 2.99+ с входом, [Claude Code](https://claude.com/claude-code) 2.1.334+ и [Codex CLI](https://github.com/openai/codex) с входом, `jq`, `timeout` (на macOS: `brew install coreutils`).

**1. Установка и обновление.** Одна команда в терминале. Ставит Archon, Bun, revmux, Playwright MCP, Compound Engineering, пакет и скиллы. Повторный запуск обновляет до последнего релиза:

```bash
curl -fsSL https://raw.githubusercontent.com/malinindev/engineering-workflows/main/install.sh | bash
```

**2. Настройка репозитория**, один раз: в Claude Code или Codex внутри репозитория продукта выполните `/setup-repo` (в Codex — `$setup-repo`). Скилл подключает репозиторий к Archon и находит в нём всё, что нужно запускам: команды проверок, запуск приложения (или нескольких) для QA, установку зависимостей и локальные `.env` для рабочей копии. Показывает это и спрашивает, как сохранить:

- **только у себя** — работает сразу, в git ничего не попадает;
- **PR для команды** — настройки появятся у всех после мержа.

Дальше — задачи, из Claude Code или Codex в репозитории продукта:

| Команда | Что происходит |
| --- | --- |
| `/feature Пользователи бросают длинные формы` | Вся цепочка: бриф → спецификация → план → PR, с тремя согласованиями |
| `/discovery …` | Только бриф |
| `/specify …` | Спецификация. Если задача слишком сырая, сначала сам запустит Discovery |
| `/engineer Итог показывает 36.666666 вместо 36.67` | Баг или техзадача сразу в разработку. Если у задачи есть спецификация, план строится по ней |

В Codex те же скиллы вызываются как `$feature`, `$engineer` и так далее. Скилл запускает workflow и следит за ним. На согласовании он показывает документ и передаёт ваш ответ Archon: утвердить, попросить правки или остановить. В конце даёт ссылки на PR и отчёт.

### Проверено живыми прогонами

Все прогоны — на [engineering-workflows-demo](https://github.com/malinindev/engineering-workflows-demo), маленьком веб-приложении с CI. Каждый PR открыл пакет сам, человек отвечал только на согласования.

| PR | Что проверено |
| --- | --- |
| [#1](https://github.com/malinindev/engineering-workflows-demo/pull/1) | Баг сразу в Engineering, без согласований. Независимая проверка за три раунда: дважды нашла дефекты, их исправили. Видео и скриншот QA в PR, отчёт комментарием |
| [#2](https://github.com/malinindev/engineering-workflows-demo/pull/2) | Скилл `/engineer` из Claude Code. Сам выбрал ключ задачи, запустил Engineering, довёл до PR и отчитался |
| [#3](https://github.com/malinindev/engineering-workflows-demo/pull/3) | `/feature` от сырой идеи. Бриф отправлен на доработку и утверждён со второго раза. Спецификация с архитектурными решениями утверждена. План прошёл ревью revmux за два круга и утверждён. QA прошло 16 из 16 сценариев |
| [#7](https://github.com/malinindev/engineering-workflows-demo/pull/7) | Фича без согласований. Первый запуск остановился как `blocked`: проверки требований и тестов были слишком строгими. После их калибровки повторный запуск дошёл до PR |
| [#8](https://github.com/malinindev/engineering-workflows-demo/pull/8) → [#9](https://github.com/malinindev/engineering-workflows-demo/pull/9) | Стек PR при `stack: always`: две фичи, по одной на PR, #9 стоит на ветке #8. Доставка сверила цепочку веток. QA прошло 9 из 9, видео и скриншоты приложены к PR |
| [#14](https://github.com/malinindev/engineering-workflows-demo/pull/14) → [#15](https://github.com/malinindev/engineering-workflows-demo/pull/15) | Сложная задача с округлением. Три первых запуска честно остановились с `blocked`: проверка не пропускала код, который расходился с документом. После калибровки проверок четвёртый запуск сошёлся. Неверный приёмочный пример исправлен по согласованию с Codex и записан в отклонения. После пересборки стека код сдвинулся, и проверка прошла заново, прежде чем принять результат |
| [#11](https://github.com/malinindev/engineering-workflows-demo/pull/11) → [#12](https://github.com/malinindev/engineering-workflows-demo/pull/12) | Стек после финальных доработок: план и выводы через навыки CE, сверка числа PR с планом и CI на каждом слое. Принято с первого круга, QA 6 из 6, к PR приложены видео и скриншот каждого сценария |

Ещё проверено: установка одной командой с нуля в пустом домашнем каталоге, `/setup-repo` в обоих режимах на [engineering-workflows-sandbox](https://github.com/malinindev/engineering-workflows-sandbox) (два приложения: QA запустил только то, чьи файлы меняла задача; зависимости в рабочей копии поставил `npm ci` из `postCreate`), хуки на каждом событии, итог `blocked` при исчерпании кругов.

## Как это работает

### Как шаги вызывают навыки

Все четыре скилла (`/feature`, `/discovery`, `/specify`, `/engineer`) только запускают Archon и ведут запуск: ждут, показывают документы на согласование, передают ответы. Поэтому в каждом `SKILL.md` всего несколько строк: какой workflow запустить и с какими входами. Общая процедура для всех лежит в [`skills/_shared/run-and-follow.md`](skills/_shared/run-and-follow.md). Работу делают шаги workflow. Навыки плагинов Claude Code вызываются из промптов этих шагов в папках `commands/`. Сейчас подключён один плагин — Compound Engineering, но механизм для любого плагина одинаковый.

Путь от команды до навыка на примере `/engineer` и плана небольшой задачи. У остальных скиллов он такой же, отличаются только workflow и шаги:

```mermaid
flowchart TD
    A["Вы пишете /engineer в чате"]
    B["skills/engineer/SKILL.md<br/>инструкция агенту в чате"]
    C["archon workflow run …:engineer"]
    D["workflows/engineer/engineer.yaml<br/>этап: список блоков"]
    E["workflows/engineer-plan/engineer-plan.yaml<br/>шаг plan-small"]
    F["Новая сессия Claude Code<br/>промпт engineer-plan/commands/plan.md"]
    G["Compound Engineering: ce-plan"]

    A --> B
    B -->|"run-and-follow.md"| C
    C --> D
    D -->|"include: engineer-plan"| E
    E -->|"command: plan"| F
    F -->|"первая строка:<br/>/compound-engineering:ce-plan"| G
```

**Что означает YAML.** Если исследование кода показало, что задачи хватает для плана, Archon выбирает шаг планирования по её размеру. Для `small` выполняется этот шаг из [`workflows/engineer-plan/engineer-plan.yaml`](workflows/engineer-plan/engineer-plan.yaml):

```yaml
- id: plan-small
  when: "$context.output.size == 'small'"
  command: plan  # промпт из commands/plan.md
  model: ['@ew-planner', sonnet]
  plugins: [compound-engineering@engineering-workflows]
  skills: [compound-engineering:ce-plan, compound-engineering:ce-doc-review]
```

`command: plan` говорит Archon взять промпт из `commands/plan.md` для новой сессии Claude Code. `plugins` подключает к ней плагин, `skills` разрешает перечисленные навыки. Сам вызов стоит в первой строке [`workflows/engineer-plan/commands/plan.md`](workflows/engineer-plan/commands/plan.md):

```text
/compound-engineering:ce-plan Pipeline mode. …
```

Claude Code раскрывает эту команду в полную инструкцию навыка при запуске сессии: навык загружается всегда, а не по решению агента. Остальной текст промпта — правила этого пакета для плана: никого не спрашивать, куда положить документ, какими должны быть подзадачи.

**Как найти остальные вызовы.** У шага `command: <имя>` промпт лежит в `commands/<имя>.md` в папке того же блока. Навык может вызываться и текстом, например в [`workflows/engineer-build/commands/implement.md`](workflows/engineer-build/commands/implement.md):

```text
Run the `compound-engineering:ce-work` skill in return-to-caller mode with a work statement for this
unit only:
```

**Как подключить другой плагин.**

1. Добавить его в [`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json), закрепив по commit, как Compound Engineering.
2. Добавить его установку в `install_claude_plugins` в [`toolchain/setup.sh`](toolchain/setup.sh): сейчас там ставится только Compound Engineering.
3. В нужном шаге указать `plugins: [<плагин>@engineering-workflows]` и `skills: [<плагин>:<навык>]`, а в его промпте вызвать навык: первой строкой `/<плагин>:<навык> …` или текстом.

Другие инструменты подключаются иначе. `script: revmux` запускает скрипт, который вызывает revmux для ревью силами Claude и Codex. `provider: codex` отдаёт шаг Codex вместо Claude. Агенту слепого QA доступен только браузер через Playwright MCP. А в шаге `script: verdict` обязательные условия приёмки проверяет код, без модели.

### Этапы и задача

Задача — это **item** Archon с ключом, например `PPW-123`. Каждый этап — отдельный запуск на этом item. Итог этапа (бриф, спецификация) хранится в базе Archon как результат запуска. Следующий этап читает его оттуда (`result_of`) и стартует сам, по связке `run_ended`, которую `/setup-repo` регистрирует для репозитория.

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
    P2 --> PRV[Ревью плана · revmux<br/>и доработка, кругами]
    P3 --> PRV
    P1 --> PA{{Согласование плана}}
    PRV --> PA
    PA -->|правки| RW[Доработка плана<br/>и повторное ревью]
    RW --> PA
    PA -->|утвердить| PICK
    P1 -.->|согласование выключено| PICK
    PRV -.->|согласование выключено| PICK

    subgraph BUILD["Реализация: по одной подзадаче"]
        PICK[Взять следующую подзадачу] --> U[ce-work: подзадача]
        U -->|застрял| C[Решение Codex]
        C --> U
        U -->|готово| V[Проверки проекта]
        V -->|ошибка| U
        V -->|прошли| SR[Ревью подзадачи · revmux]
        SR -->|замечания| U
        SR -->|чисто| MORE{Остались подзадачи?}
        MORE -->|да| PICK
    end

    MORE -->|нет| SIM[ce-simplify-code]
    SIM --> INT

    subgraph CHECK["Проверка и доставка, кругами"]
        INT[Интеграционные проверки] --> CR[Код-ревью · revmux]
        INT --> RQ[Требования · Codex]
        INT --> TQ[Качество тестов]
        INT --> QA[Слепое QA с видео]
        CR --> VER{Вердикт<br/>судья Fable при противоречиях}
        RQ --> VER
        TQ --> VER
        QA --> VER
        INT -->|ошибка| FIX
        VER -->|исправить| FIX[ce-work: исправления]
        FIX --> INT
        VER -->|принято| SHIP[PR или стек · ce-commit-push-pr<br/>CI · ce-babysit-pr<br/>выводы · ce-compound]
        SHIP -->|код изменился| INT
    end

    SHIP -->|готово| REP[Отчёт в PR]
```

Пунктир — путь, когда согласование плана выключено.

- **Исследование** определяет вид задачи (баг, фича, техзадача), размер (Small, Medium, Large) и затрагивает ли она интерфейс. От размера зависят модель планировщика и ревью плана.
- **План** пишет `ce-plan`. Каждая подзадача (U-ID) — шаг, после которого всё собирается и тесты зелёные: тесты и код, который их проходит, — в одной подзадаче. Для бага подзадача, которая его исправляет, начинается с теста, воспроизводящего баг. План Medium и Large проверяет revmux. Если после последнего круга ревью остались серьёзные замечания, их видит человек при согласовании, а без согласования запуск останавливается с `blocked`.
- **Реализация** идёт по одной подзадаче. `ce-work` делает подзадачу и коммитит её. Затем проверки проекта, затем ревью revmux только этих коммитов. Следующая подзадача начинается, когда ревью чистое. Если реализатор застрял или требование невыполнимо, решение принимает Codex. Изменение требования записывается в документ с пометкой `(changed at implementation: …)` и попадает в отчёт. Остановки нет.
- **Проверка всей задачи** идёт на одном commit, в несколько независимых сторон сразу: код-ревью revmux (Claude и Codex), проверка требований (Codex), качество тестов, слепое QA. Противоречия разбирает независимый судья. Обязательные проверки — условия в коде, их не может отменить ни сводка, ни судья: исправление прошлого круга завершилось, проверки проекта прошли (после исправлений — и быстрые `verify_command`, и `integration_command`), рабочая копия чистая, ревью завершилось без серьёзных замечаний, проверка требований оценила каждое R-ID и AE-ID документа и все выполнены, нет серьёзных проблем в тестах, а для изменения интерфейса QA прошло каждый сценарий.
- **Доставка.** `ce-commit-push-pr` открывает PR или стек PR. Large и нарезанные на слайсы Medium уходят стеком через `gh stack`. `ce-babysit-pr` доводит CI и замечания ботов до зелёного, `ce-compound` сохраняет выводы. Затем пакет сверяется с GitHub: PR столько, сколько слайсов в плане, все открыты, у каждого зелёный CI, каждый слой стека стоит на слое ниже и добавляет свои коммиты, голова верхнего PR — именно проверенный commit, рабочая копия чистая. Если код изменился после проверки, проверка повторяется на новом commit.
- **Отчёт** — `report.md` в артефактах и комментарий к PR. В нём что сделано, как проверено, отклонения от плана и что осталось человеку.

У каждого цикла есть предел: `review_rounds` для подзадачи и плана, `check_rounds` для проверки всей задачи, `max_returns` для возвратов в спецификацию. Если предел исчерпан, запуск завершается с итогом `blocked`. Причина видна в `archon workflow attention` и в итоге запуска.

### Слепое QA

QA-агент не видит код. У него нет инструментов для файлов и оболочки, только браузер (Playwright MCP). Опасные инструменты браузера, например запуск произвольного кода, отключены. Он получает адрес приложения и приёмочные сценарии, зафиксированные при утверждении плана. На каждый сценарий он записывает видео и делает скриншот. Видео прикладываются к PR.

Приложение запускает команда проекта `qa_start_command` на свободном порту `$PORT`. В репозитории с несколькими приложениями (`qa_apps`) запускаются те, чьи файлы меняет задача, каждое на своём порту, и QA проверяет сценарий в нужном. Сценарий считается пройденным, только если QA вернул по нему `pass`. Сверка идёт по ID с теми сценариями, что зафиксированы при утверждении плана: пропущенный, повторённый, проваленный или заблокированный сценарий — не пройден. Пройденный сценарий подтверждается видео и скриншотом из этого же круга проверки: файлы прошлых кругов не засчитываются и к PR не прикладываются.

- Если задача меняет интерфейс, а команда не задана, запуск завершается с `blocked`: проверить UI нечем, и это видно сразу, а не пропускается молча.
- Если приложение не запустилось из-за изменения, это дефект: он уходит на исправление, как любой другой.

### Где смотреть результаты

| Команда | Что показывает |
| --- | --- |
| `archon workflow runs --item PPW-123` | Все запуски задачи |
| `archon workflow get <run-id>` | Итог и статус |
| `archon workflow artifacts <run-id>` | Файлы запуска |
| `archon workflow artifacts <run-id> doc.md` | Спецификацию с планом |
| `archon workflow artifacts <run-id> report.md` | Отчёт |
| `archon workflow attention` | Что ждёт человека |
| `archon workflow resume <run-id>` | Продолжает запуск после сбоя |

Веб-консоль Archon (`archon serve`) показывает то же самое.

## Настройки проекта

Файл `.archon/packs/malinindev.engineering-workflows.yaml` в репозитории продукта. `/setup-repo` создаёт его сам, дальше его можно править руками. Один запуск меняет настройки флагом `--input имя=значение`.

Все настройки необязательны, но без `verify_command` код не проверяется командами самого проекта, а без `qa_start_command` или `qa_apps` задача с интерфейсом останавливается с `blocked`.

В режиме «только у себя» файл не коммитится: он скрыт в `.git/info/exclude`, а `worktree.copyFiles` в локальном `.archon/config.yaml` копирует его в каждый запуск. Archon начинает запуск с базовой ветки на GitHub и незакоммиченный файл без этого не увидел бы.

| Настройка | По умолчанию | Что делает |
| --- | --- | --- |
| `approve_brief`, `approve_spec`, `approve_plan` | `true` | Согласование человеком |
| `verify_command` | — | Быстрые проверки после каждой подзадачи: типы, линтер, связанные тесты |
| `integration_command` | `verify_command` | Полные проверки перед независимой проверкой и после каждого изменения |
| `qa_start_command` | — | Запускает приложение на `$PORT` для слепого QA |
| `qa_ready_path` | `/` | Путь, ответ которого означает «приложение запустилось» |
| `qa_apps` | — | Для репозитория с несколькими приложениями, вместо `qa_start_command`: список `{name, paths, start, ready}`. QA запускает приложения, в чьих папках задача меняет файлы, а если не меняет ни в одной — все |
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

Несколько приложений:

```yaml
settings:
  qa_apps: |
    - name: paperwork
      paths: [apps/paperwork/]
      start: pnpm --filter paperwork dev --port $PORT
    - name: builder
      paths: [apps/builder/]
      start: pnpm --filter builder dev --port $PORT
```

Рабочая копия запуска — свежая копия базовой ветки, без `node_modules` и без gitignored файлов. Поэтому `/setup-repo` пишет и `.archon/config.yaml`: `worktree.postCreate` ставит зависимости, `worktree.copyFiles` копирует локальные `.env`.

Базовая ветка PR — базовая ветка проекта в Archon: `worktree.baseBranch` в `.archon/config.yaml` или ветка по умолчанию.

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
- **Скрипт берётся из commit, на котором начался запуск**, а не из рабочей копии, которую правит агент. Это защита того же рода, что `pull_request_target` в GitHub.
  - Папка хука извлекается из этого commit во временный каталог, и скрипт запускается из его корня. Файлы рядом с хуком доступны по пути от корня проекта (`.archon/hooks/lib.sh`) или через `$(dirname "$0")`, и это тоже доверенные копии.
  - Путь к рабочей копии запуска — в `EW_CHECKOUT`.
  - Секреты хук берёт сам, например через `gh auth` или файл вне репозитория. Всё, что лежит в окружении Archon (`.archon/.env`), видят и агенты.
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

## Повтор этапа

- **Запуск упал** (сбой модели, сети, машины): `archon workflow resume <run-id>` продолжает с места остановки. Завершённые шаги не повторяются.
- **Запуск закончился с `blocked`** или нужен заново с другими входами: новый запуск того же этапа на том же item. `--supersedes <run-id>` берёт входы прошлого запуска, а флагами `--input` можно заменить нужные.
- **Новые требования к уже сделанной задаче:** `/specify` на том же item. Новая спецификация дописывает прежнюю, а Engineering возьмёт её при следующем запуске.

## Запуск без скиллов

Скиллы — тонкая обёртка над CLI Archon. То же самое руками, из репозитория продукта.

Баг или техзадача сразу в Engineering:

```bash
archon workflow run malinindev/engineering-workflows:engineer --cwd . --item PPW-123 --input task="Итог показывает 36.666666 вместо 36.67" --detach --json
```

Вся цепочка от Discovery до PR:

```bash
archon workflow run malinindev/engineering-workflows:discovery --cwd . --item PPW-124 --input target=engineer --input task="Пользователи бросают длинные формы" --detach --json
```

Дальше запуск ведётся этими командами:

| Команда | Что делает |
| --- | --- |
| `archon workflow wait --item PPW-124 --json` | Ждёт паузы на согласование или конца |
| `archon workflow approve <run-id> --occurrence <id> --detach` | Утверждает документ |
| `archon workflow reject <run-id> "что поправить" --occurrence <id> --detach` | Просит правки |
| `archon workflow respond <run-id> stop "причина" --occurrence <id> --detach` | Останавливает запуск |

## Устройство репозитория

```
engineering-workflows/
├── install.sh                   установка и обновление одной командой
├── skills/                      /setup-repo и скиллы запуска: /discovery /specify /engineer /feature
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
│   ├── setup.sh                 установка инструментов и подключение репозитория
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
bun install && toolchain/validate.sh
```

`validate.sh` проверяет типы, unit-тесты, `archon validate`, фикстуры, имена скиллов CE и marketplace. Моделей он не вызывает и запускается в CI на каждый PR. Живой прогон — в демо-проекте:

```bash
archon workflow run engineer --workflow-source ~/.engineering-workflows/workflows --cwd ~/repos/engineering-workflows-demo --item DEMO-1 --input task="…"
```

## Ограничения

- **Запуск продолжается только на той машине, где начат.** Рабочая копия и артефакты лежат на её диске, так устроен Archon. Пауза на согласование держит запуск на этой машине.
- **Хуки при падении процесса.** `on_workflow_completed` вызывается и при сбое шага. Если же убит сам процесс Archon, события нет, пока запуск не продолжат через `archon workflow resume`.
- **Стеки PR требуют, чтобы в репозитории были включены stacked pull requests GitHub.** Если они недоступны, при `stack: auto` доставка открывает один PR и пишет об этом в отчёте, при `stack: always` запуск завершается `failed` с причиной.
- **Слепое QA проверяет то, что видно в браузере.** Мобильные приложения, CLI и API оно не проверяет: их поведение проверяют тесты и проверка требований.

## Лицензия

MIT
