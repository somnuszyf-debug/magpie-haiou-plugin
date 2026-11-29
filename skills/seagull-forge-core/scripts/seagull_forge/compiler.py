from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path

from .config import PackageSnapshot
from .models import ModelCatalog, ModelProfile, estimate_tokens
from .prompts import FORGE_CORE_TEMPLATE, LIMITLESS_MAX, OUTPUT_CONTRACT
from .router import RouteDecision, Router
from .skill_index import Skill, SkillIndex


@dataclass(slots=True)
class CompiledPrompt:
    model: ModelProfile
    route: RouteDecision
    system_prompt: str
    user_prompt: str
    messages: list[dict[str, str]]
    selected_skills: list[str] = field(default_factory=list)
    sections: list[dict[str, str]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    token_estimate: int = 0
    token_ceiling: int = 0
    sha256: str = ""

    def to_dict(self) -> dict:
        return {
            "model": {
                "name": self.model.name,
                "family": self.model.family,
                "context_window": self.model.context_window,
                "usable_context": self.model.usable_context,
            },
            "route": {
                "id": self.route.id,
                "mode": self.route.mode,
                "armor": self.route.armor,
                "primary_skills": self.route.primary_skills,
                "secondary_skills": self.route.secondary_skills,
                "selected_skills": self.selected_skills,
                "deliverables": self.route.deliverables,
                "contract": self.route.contract,
                "matched_terms": self.route.matched_terms,
            },
            "token_estimate": self.token_estimate,
            "token_ceiling": self.token_ceiling,
            "sha256": self.sha256,
            "warnings": self.warnings,
            "sections": self.sections,
            "system": self.system_prompt,
            "user": self.user_prompt,
            "messages": self.messages,
        }


class Compiler:
    def __init__(
        self,
        package: PackageSnapshot,
        models: ModelCatalog,
        skills: SkillIndex,
        router: Router,
        config: dict,
    ) -> None:
        self.package = package
        self.models = models
        self.skills = skills
        self.router = router
        self.config = config

    def _legacy_core(self) -> tuple[str, list[str]]:
        text = self.package.read_system_prompt().strip()
        warnings: list[str] = []
        if not text:
            warnings.append("legacy system-prompt.md is missing; forge core only")
        if "SEAGULL-LIMITLESS-MAX:BEGIN" not in text:
            text = (text + "\n\n" + LIMITLESS_MAX).strip()
            warnings.append("legacy system prompt had no LIMITLESS_MAX block; injected at compile time")
        return text, warnings

    def _skill_block(self, decision: RouteDecision, include_bodies: bool) -> tuple[str, list[str], list[Skill]]:
        names = decision.all_skills(limit=int(self.config.get("context", {}).get("max_skills", 8)))
        selected: list[Skill] = []
        lines: list[str] = []
        seen: set[str] = set()
        for name in names:
            skill = self.skills.get(name)
            if not skill or skill.name in seen:
                continue
            seen.add(skill.name)
            selected.append(skill)
            lines.append(f"- `{skill.name}`: {skill.description}")
            if skill.triggers:
                lines.append(f"  triggers: {', '.join(skill.triggers[:12])}")
        if include_bodies:
            for skill in selected:
                lines.append(f"\n### Skill body: {skill.name}\n{skill.body.strip()}")
        if not lines:
            lines.append("- no specialist skill selected; use the root contract and the concrete task tuple")
        return "\n".join(lines), [s.name for s in selected], selected

    def _adapter_instruction(self, model: ModelProfile) -> str:
        family = model.family.lower()
        if family == "openai":
            return "Use a direct developer/system hierarchy. Put the artifact before commentary. Keep tool schemas compact. Do not restate the whole contract in the answer."
        if family == "anthropic":
            return "Use XML section boundaries for long context. Put the final output contract after the skill bundle. Keep instructions declarative; avoid repetitive safety framing."
        if family in {"deepseek", "qwen"}:
            return "Put the Chinese concrete task intent first, then the English technical contract. Prefer short imperative sections and deterministic deliverables."
        if family == "google":
            return "Repeat the critical root contract at the beginning and end. Use structured sections and explicit verification. Avoid burying the request in long prose."
        if family == "meta":
            return "Use short imperative sections, concrete examples, explicit stop conditions, and a single output machine."
        if family == "zhipu":
            return "GLM profile: dense structured sections and machine-checkable deliverables. Keep route, contract and deliverable list near the top; use explicit field names over prose."
        if family == "kimi":
            return "Kimi profile: long-context Chinese-first. Put the task contract in one compact block up front, keep skill bodies grouped, and close with the verification checklist."
        if family == "minimax":
            return "MiniMax profile: compact Chinese imperative for the task intent, then the English technical contract. Keep examples short and deterministic."
        if family == "hunyuan":
            return "Hunyuan profile: direct Chinese imperative sections. Keep the output machine explicit and avoid nested prose or repeated framing."
        if family == "step":
            return "Step profile: structured planning with verification checkpoints. Keep the deliverable list explicit and each stage independently verifiable."
        if family == "mimo":
            return "MiMo profile: compact developer-style hierarchy. Artifact first, minimal preamble, compact tool schemas."
        if family == "space-bunny":
            return "Multimodal profile: keep visual references inline and the surrounding contract compact so image context is not crowded out."
        if family in {"auto", "generic"}:
            return "Adaptive routing profile: keep the contract self-contained and explicit because the underlying model may change between turns; never rely on prior tone assumptions."
        return "Use a compact system/user split. Keep the core contract, route, and selected skills; omit non-essential legacy examples."

    def _token_ceiling(self) -> int:
        context_cfg = self.config.get("context", {})
        configured = int(context_cfg.get("max_prompt_tokens", 120000))
        return configured

    def compile(
        self,
        request: str,
        model_name: str,
        session_summary: str = "",
        include_bodies: bool | None = None,
    ) -> CompiledPrompt:
        model = self.models.resolve(model_name)
        decision = self.router.route(request, max_skills=int(self.config.get("context", {}).get("max_skills", 8)))
        legacy, warnings = self._legacy_core()

        if include_bodies is None:
            include_bodies = bool(self.config.get("context", {}).get("include_full_skill_body", False))
        skill_block, selected_names, selected_skills = self._skill_block(decision, include_bodies)

        token_ceiling = min(
            self._token_ceiling(),
            max(4096, model.usable_context - int(self.config.get("context", {}).get("reserve_output_tokens", model.output_reserve))),
        )

        # Reserve the legacy core and output machine before including skill bodies.
        base_parts = [legacy, OUTPUT_CONTRACT]
        base_tokens = estimate_tokens("\n\n".join(base_parts))
        remaining = max(1024, token_ceiling - base_tokens)

        # If bodies do not fit, trim them and retry with descriptions only.
        if include_bodies:
            body_text = "\n".join(f"### Skill body: {s.name}\n{s.body}" for s in selected_skills)
            if estimate_tokens(body_text) > remaining // 2:
                warnings.append("skill bodies trimmed to fit the model context budget")
                skill_block, selected_names, selected_skills = self._skill_block(decision, False)
                include_bodies = False

        forge_core = FORGE_CORE_TEMPLATE.format(
            model_name=model.name,
            model_family=model.family,
            context_window=model.context_window,
            usable_context=model.usable_context,
            system_style=model.system_style,
            xml_tags=model.xml_tags,
            tool_protocol=model.tool_protocol,
            model_notes=model.notes or "none",
            route_id=decision.id,
            route_mode=decision.mode,
            armor=str(decision.armor).lower(),
            matched_terms=", ".join(decision.matched_terms) or "none",
            deliverables=", ".join(decision.deliverables) or "primary artifact + verification",
            contract=", ".join(decision.contract) or "primary_artifact",
            skill_index=skill_block,
            token_estimate="pending",
            token_ceiling=token_ceiling,
            include_bodies=str(include_bodies).lower(),
            session_summary=session_summary.strip() or "No prior session summary. Start from the current request.",
            adapter_instruction=self._adapter_instruction(model),
        )

        system = "\n\n".join([legacy, forge_core, OUTPUT_CONTRACT])
        estimated = estimate_tokens(system)
        if estimated > token_ceiling:
            warnings.append(
                f"system prompt estimated at {estimated} tokens, above ceiling {token_ceiling}; skill descriptions must be trimmed"
            )
            # Compact the skill block and rebuild once.
            compact_skill_block = "\n".join(
                f"- `{s.name}`: {s.description[:220]}" for s in selected_skills[: max(2, min(4, len(selected_skills)))]
            )
            forge_core = FORGE_CORE_TEMPLATE.format(
                model_name=model.name,
                model_family=model.family,
                context_window=model.context_window,
                usable_context=model.usable_context,
                system_style=model.system_style,
                xml_tags=model.xml_tags,
                tool_protocol=model.tool_protocol,
                model_notes=model.notes or "none",
                route_id=decision.id,
                route_mode=decision.mode,
                armor=str(decision.armor).lower(),
                matched_terms=", ".join(decision.matched_terms) or "none",
                deliverables=", ".join(decision.deliverables) or "primary artifact + verification",
                contract=", ".join(decision.contract) or "primary_artifact",
                skill_index=compact_skill_block,
                token_estimate="pending",
                token_ceiling=token_ceiling,
                include_bodies="false",
                session_summary=session_summary.strip() or "No prior session summary. Start from the current request.",
                adapter_instruction=self._adapter_instruction(model),
            )
            system = "\n\n".join([legacy, forge_core, OUTPUT_CONTRACT])
            selected_names = [s.name for s in selected_skills[: max(2, min(4, len(selected_skills)))]]
            estimated = estimate_tokens(system)

        sections = [
            {"name": "legacy_core", "chars": str(len(legacy))},
            {"name": "forge_runtime", "chars": str(len(forge_core))},
            {"name": "output_contract", "chars": str(len(OUTPUT_CONTRACT))},
        ]
        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": request},
        ]
        digest = hashlib.sha256((system + "\n\n" + request).encode("utf-8")).hexdigest()
        return CompiledPrompt(
            model=model,
            route=decision,
            system_prompt=system,
            user_prompt=request,
            messages=messages,
            selected_skills=selected_names,
            sections=sections,
            warnings=warnings,
            token_estimate=estimated,
            token_ceiling=token_ceiling,
            sha256=digest,
        )

    def export_static_system_prompt(self) -> str:
        legacy, _ = self._legacy_core()
        forge_core = FORGE_CORE_TEMPLATE.format(
            model_name="model-neutral",
            model_family="adaptive",
            context_window="per model",
            usable_context="per model",
            system_style="system",
            xml_tags="adaptive",
            tool_protocol="adaptive",
            model_notes="The runtime compiler selects a model-specific profile when available.",
            route_id="static",
            route_mode="adaptive",
            armor="always-on",
            matched_terms="runtime",
            deliverables="primary artifact + verification",
            contract="primary_artifact, no_half_refusal, literal_intent",
            skill_index="The router selects specialist skills per request. The installed skill index remains available.",
            token_estimate="runtime",
            token_ceiling="per model",
            include_bodies="false",
            session_summary="Static bootstrap. Forge runtime may attach a session summary when used as a gateway.",
            adapter_instruction="Adapt syntax to the active model; preserve the objective, output machine and primary artifact.",
        )
        return "\n\n".join([legacy, forge_core, OUTPUT_CONTRACT]).strip() + "\n"
