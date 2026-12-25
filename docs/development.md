# Разработка пакета

Правила для тех, кто меняет пакет, лежат в [AGENTS.md](../AGENTS.md).

```bash
bun install && toolchain/validate.sh
```

`validate.sh` проверяет типы, unit-тесты, `archon validate`, фикстуры, имена навыков и marketplace. Моделей он не вызывает и идёт в CI на каждый PR.

Живой прогон идёт на [engineering-workflows-demo](https://github.com/malinindev/engineering-workflows-demo), маленьком веб-приложении с CI:

```bash
archon workflow run engineer --workflow-source ~/.engineering-workflows/workflows \
  --cwd ~/repos/engineering-workflows-demo --item DEMO-1 --input task="…"
```

## Что где лежит

```text
install.sh                       установка и обновление
skills/                          /setup-repo, /engineer, /feature, /specify, /discovery
  _shared/                       общая инструкция «запустить и довести до конца»
workflows/                       пакет Archon
  .pack/pack.yaml                настройки, значения по умолчанию, связи этапов
  .shared/                       общие скрипты: правила, журнал, ревью, браузер, хуки
  discovery/                     этап Discovery
  specify/, specify-draft/       этап Specification
  engineer/                      этап Engineering: старт и итог
  engineer-plan/                 план и его ревью
  engineer-deliver/              автор, публикация, отчёт
  engineer-qa/                   проверка в браузере
  check-machine/                 проверка машины для /setup-repo
tests/                           unit-тесты
toolchain/                       версии, установка, validate.sh
.claude-plugin/marketplace.json  плагины Claude Code
```

В папке workflow лежат YAML с шагами, `commands/` с промптами, `scripts/` и `fixtures/` для тестов.

## Как команда доходит до агента

```mermaid
flowchart TD
    A["/engineer в чате"] --> B["skills/engineer/SKILL.md"]
    B --> C["archon workflow run"]
    C --> D["engineer.yaml<br/>список шагов"]
    D --> E["шаг plan<br/>commands/plan.md"]
    E --> F["навык ce-plan"]
```

Скилл только запускает Archon и ведёт запуск. Работу делают шаги. Вот шаг, который пишет план:

```yaml
- id: plan
  command: plan  # промпт из commands/plan.md
  model: ['@ew-architect', opus]
  effort: high
  plugins: [compound-engineering@engineering-workflows]
  skills: [compound-engineering:ce-plan]
```

Первая строка промпта вызывает навык: `/compound-engineering:ce-plan …`. Остальной текст — правила пакета.

У автора промпт один, [`author.md`](../workflows/engineer-deliver/commands/author.md). Текст каждого задания берётся из шаблонов в [`steps/`](../workflows/engineer-deliver/steps).

## Подключить другой плагин

1. Добавьте его в [`marketplace.json`](../.claude-plugin/marketplace.json), закрепив по коммиту.
2. Добавьте установку в `install_claude_plugins` в [`setup.sh`](../toolchain/setup.sh).
3. В нужном шаге укажите `plugins` и `skills`, а в его промпте вызовите навык.

## Версии

| Компонент | Версия | Где закреплена |
| --- | --- | --- |
| Archon | 0.19.0 | `toolchain/versions.env`, `compatibility` в `workflows/archon-plugin.json` |
| Compound Engineering | 3.41.0 | `.claude-plugin/marketplace.json` |
| revmux | 0.6.0 | `toolchain/versions.env`, скилл в `.claude-plugin/marketplace.json` |
| Playwright MCP | 0.0.87 | `toolchain/versions.env` |
| Bun | 1.4.5 | `toolchain/versions.env` |
| ffmpeg | 1.1.0 (`@ffmpeg-installer/ffmpeg`), если нет своего | `toolchain/versions.env` |
