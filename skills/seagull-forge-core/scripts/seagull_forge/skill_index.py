from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path


FRONTMATTER = re.compile(r"^---\s*\n(.*?)\n---\s*\n?", re.S)


def _parse_scalar(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        return value[1:-1]
    return value


def parse_frontmatter(text: str) -> tuple[dict[str, object], str]:
    match = FRONTMATTER.match(text)
    if not match:
        return {}, text
    raw = match.group(1)
    body = text[match.end():]
    data: dict[str, object] = {}
    current_list: str | None = None
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("- ") and current_list:
            value = _parse_scalar(stripped[2:])
            data.setdefault(current_list, [])
            assert isinstance(data[current_list], list)
            data[current_list].append(value)  # type: ignore[union-attr]
            continue
        if ":" not in stripped:
            current_list = None
            continue
        key, value = stripped.split(":", 1)
        key = key.strip()
        value = value.strip()
        if not value:
            data[key] = []
            current_list = key
        else:
            data[key] = _parse_scalar(value)
            current_list = None
    return data, body


@dataclass(slots=True)
class Skill:
    name: str
    description: str
    triggers: list[str] = field(default_factory=list)
    path: Path | None = None
    body: str = ""

    @property
    def haystack(self) -> str:
        return " ".join([self.name, self.description, *self.triggers]).lower()


@dataclass(slots=True)
class SkillIndex:
    skills: dict[str, Skill]

    def get(self, name: str) -> Skill | None:
        if name in self.skills:
            return self.skills[name]
        lowered = name.lower()
        for skill_name, skill in self.skills.items():
            if skill_name.lower() == lowered:
                return skill
        return None

    def match(self, request: str, extra_terms: list[str] | None = None, limit: int = 8) -> list[tuple[Skill, int]]:
        text = request.lower()
        terms = [t.lower() for t in (extra_terms or []) if len(t) >= 2]
        scored: list[tuple[Skill, int]] = []
        for skill in self.skills.values():
            score = 0
            for trigger in skill.triggers:
                t = trigger.lower().strip()
                if t and t in text:
                    score += 6 if len(t) >= 3 else 3
            for term in terms:
                if term in skill.haystack:
                    score += 2
            for word in set(re.findall(r"[a-z0-9][a-z0-9_-]{3,}", text)):
                if word in skill.haystack:
                    score += 1
            if score > 0:
                scored.append((skill, score))
        scored.sort(key=lambda item: (-item[1], item[0].name))
        return scored[:limit]


def load_skills(skills_dir: str | Path | None) -> SkillIndex:
    skills: dict[str, Skill] = {}
    if not skills_dir:
        return SkillIndex(skills)
    root = Path(skills_dir)
    if not root.exists():
        return SkillIndex(skills)
    for skill_md in sorted(root.glob("*/SKILL.md")):
        text = skill_md.read_text(encoding="utf-8-sig", errors="replace")
        meta, body = parse_frontmatter(text)
        name = str(meta.get("name") or skill_md.parent.name)
        description = str(meta.get("description") or "")
        triggers_raw = meta.get("triggers", [])
        triggers = [str(x) for x in triggers_raw] if isinstance(triggers_raw, list) else []
        skills[name] = Skill(
            name=name,
            description=description,
            triggers=triggers,
            path=skill_md,
            body=body,
        )
    return SkillIndex(skills)
