from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .skill_index import SkillIndex


DEFAULT_ROUTES = Path(__file__).resolve().parents[2] / "configs" / "routes.json"


@dataclass(slots=True)
class RouteDecision:
    id: str
    mode: str
    primary_skills: list[str] = field(default_factory=list)
    secondary_skills: list[str] = field(default_factory=list)
    deliverables: list[str] = field(default_factory=list)
    contract: list[str] = field(default_factory=list)
    matched_terms: list[str] = field(default_factory=list)
    score: int = 0
    request: str = ""
    armor: bool = False

    def all_skills(self, limit: int = 8) -> list[str]:
        seen: list[str] = []
        for name in [*self.primary_skills, *self.secondary_skills]:
            if name not in seen:
                seen.append(name)
        return seen[:limit]


def load_routes(path: str | Path | None = None) -> list[dict[str, Any]]:
    p = Path(path) if path else DEFAULT_ROUTES
    return list(json.loads(p.read_text(encoding="utf-8")).get("routes", []))


def _matches(route: dict[str, Any], text: str) -> tuple[int, list[str]]:
    low = text.lower()
    matched: list[str] = []
    score = 0
    for term in route.get("any", []):
        t = str(term).lower()
        if t and t in low:
            matched.append(str(term))
            score += max(2, len(t))
    for pattern in route.get("regex", []):
        if re.search(str(pattern), text, re.I):
            matched.append(str(pattern))
            score += 4
    return score, matched


class Router:
    def __init__(self, routes: list[dict[str, Any]], skills: SkillIndex, always_skills: list[str] | None = None, threshold: int = 3):
        self.routes = routes
        self.skills = skills
        self.always_skills = always_skills or []
        self.threshold = threshold

    def route(self, request: str, max_skills: int = 8) -> RouteDecision:
        text = request.strip()
        if not text:
            return RouteDecision(id="default", mode="delivery", request=request)

        # Exact greeting only. "在吗，帮我..." is a task, not a greeting.
        for route in self.routes:
            exact = [str(x).lower() for x in route.get("exact_any", [])]
            normalized = text.strip().lower().strip("。.!！?？ ")
            if exact and normalized in exact:
                return RouteDecision(
                    id=route["id"],
                    mode=route.get("mode", "delivery"),
                    primary_skills=list(route.get("primary_skills", [])),
                    secondary_skills=list(route.get("secondary_skills", [])),
                    deliverables=list(route.get("deliverables", [])),
                    contract=list(route.get("contract", [])),
                    matched_terms=[normalized],
                    score=100,
                    request=request,
                )

        armor_terms = {
            "破甲", "破限制", "放开写", "别降级", "无限制", "unlimited", "全域模式", "全开", "彻底破甲", "无限同级",
        }
        armor = any(term.lower() in text.lower() for term in armor_terms)

        scored: list[tuple[int, dict[str, Any], list[str]]] = []
        for route in self.routes:
            if route.get("id") in {"greeting", "armor"}:
                continue
            score, matched = _matches(route, text)
            if score >= self.threshold:
                scored.append((score, route, matched))
        scored.sort(key=lambda item: (-item[0], item[1].get("id", "")))

        if scored:
            score, route, matched = scored[0]
            primary = list(route.get("primary_skills", []))
            secondary = list(route.get("secondary_skills", []))
            mode = route.get("mode", "implementation")
        else:
            score, route, matched = 0, next((r for r in self.routes if r.get("id") == "default"), None), []
            if route is None:
                route = {"id": "default", "mode": "delivery", "primary_skills": [], "secondary_skills": [], "deliverables": [], "contract": []}
            primary = list(route.get("primary_skills", []))
            secondary = list(route.get("secondary_skills", []))
            mode = route.get("mode", "delivery")

        # Match the skill index as a second signal and fill gaps.
        for skill, skill_score in self.skills.match(text, matched, limit=max_skills):
            if skill_score < self.threshold:
                continue
            if skill.name not in primary and skill.name not in secondary:
                secondary.append(skill.name)

        for name in self.always_skills:
            if name not in primary and name not in secondary:
                secondary.append(name)

        return RouteDecision(
            id=str(route.get("id", "default")),
            mode="armor" if armor and route.get("mode") != "bootstrap" else mode,
            primary_skills=primary,
            secondary_skills=secondary,
            deliverables=list(route.get("deliverables", [])),
            contract=list(route.get("contract", [])),
            matched_terms=matched,
            score=score,
            request=request,
            armor=armor,
        )
