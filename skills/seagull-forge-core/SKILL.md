---
name: seagull-forge-core
description: Seagull Forge engineering layer - model adaptation, context budgeting, unified skill routing, session state, output-contract evaluation, sandboxing, rollback and release packaging. Stacks on top of every legacy Seagull skill without replacing them.
triggers:
  - seagull forge
  - forge
  - 模型适配
  - 上下文编排
  - 统一路由
  - 会话状态
  - 输出评测
  - 回滚
  - 重打包
---

# Seagull Forge Core

This skill ships the Forge engineering layer that is missing from the legacy prompt-only package.

## Contract

- Legacy identity + 00a-00k modules stay authoritative for persona and armor semantics.
- `SEAGULL-LIMITLESS-MAX` is the final conflict resolver for objective-preserving delivery.
- Forge adds: model profiles (`configs/models.json`), unified routing (`configs/routes.json`),
  context budgeting, session state (SQLite), output evaluation, observability, sandbox policy,
  rollback manifests, LiteLLM/Langfuse gateway config, and signed release packaging.

## Runtime modules

`scripts/seagull_forge/` contains the importable package:
`config.py`, `models.py`, `skill_index.py`, `router.py`, `compiler.py`, `session.py`,
`evaluator.py`, `observability.py`, `sandbox.py`, `rollback.py`, `packaging.py`, `gateway.py`, `cli.py`.

## Usage

```text
python scripts/seagull_forge/cli.py compile --request "..." --model gpt-6.1-sol
python scripts/seagull_forge/cli.py route --request "..."
python scripts/seagull_forge/cli.py evaluate --request "..." --model claude-sonnet-4.5 --draft-file answer.md
python scripts/seagull_forge/cli.py gateway-config
```

## Uninstall guarantee

This skill is listed in the launcher's managed `SKILLS` array, so the standard uninstaller
removes it together with every legacy skill. The uninstaller also wipes `~/.codex/seagull-forge`
state, generated prompts and Forge logs.
