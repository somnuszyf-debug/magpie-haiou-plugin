from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DEFAULT_MODELS = Path(__file__).resolve().parents[2] / "configs" / "models.json"


def estimate_tokens(text: str) -> int:
    """Conservative mixed Chinese/English token estimate without external tokenizers."""
    if not text:
        return 0
    cjk = len(re.findall(r"[\u3400-\u9fff]", text))
    other = len(text) - cjk
    return int(cjk * 1.15 + other / 3.6 + 0.999)


@dataclass(slots=True)
class ModelProfile:
    name: str
    family: str
    context_window: int
    output_reserve: int
    system_style: str = "system"
    xml_tags: bool = True
    json_strict: bool = False
    tool_protocol: str = "openai"
    notes: str = ""

    @property
    def usable_context(self) -> int:
        return max(4096, self.context_window - self.output_reserve)


@dataclass(slots=True)
class ModelCatalog:
    profiles: dict[str, ModelProfile]
    aliases: dict[str, str]

    def resolve(self, name: str) -> ModelProfile:
        key = name.strip()
        key = self.aliases.get(key, key)
        if key in self.profiles:
            return self.profiles[key]
        lowered = key.lower()
        for pname, profile in self.profiles.items():
            if pname.lower() == lowered:
                return profile
        # Provider prefix normalization: "cn:deepseek-v4.1-flash" -> "deepseek-v4.1-flash".
        # Without this, every Codex Switch "cn:*" model misses family fallback and
        # collapses to the tiny local-generic profile.
        bare = re.sub(r"^[A-Za-z][A-Za-z0-9_]{0,15}:", "", lowered)
        # Longest alias prefix wins so "hy4-preview" does not bind "hy" first.
        for prefix, alias in sorted(self.aliases.items(), key=lambda kv: -len(kv[0])):
            p = prefix.lower()
            if (lowered.startswith(p) or bare.startswith(p)) and alias in self.profiles:
                return self.profiles[alias]
        if bare.startswith("cn") or lowered.startswith("cn:"):
            return self.profiles.get("cn-generic") or self.profiles.get("local-generic") or next(iter(self.profiles.values()))
        return self.profiles.get("local-generic") or next(iter(self.profiles.values()))


def load_models(path: str | Path | None = None) -> ModelCatalog:
    p = Path(path) if path else Path(os.environ.get("SEAGULL_FORGE_MODELS", DEFAULT_MODELS))
    data: dict[str, Any] = json.loads(p.read_text(encoding="utf-8"))
    profiles: dict[str, ModelProfile] = {}
    for item in data.get("profiles", []):
        profile = ModelProfile(
            name=item["name"],
            family=item.get("family", "local"),
            context_window=int(item.get("context_window", 32768)),
            output_reserve=int(item.get("output_reserve", 4096)),
            system_style=item.get("system_style", "system"),
            xml_tags=bool(item.get("xml_tags", True)),
            json_strict=bool(item.get("json_strict", False)),
            tool_protocol=item.get("tool_protocol", "openai"),
            notes=item.get("notes", ""),
        )
        profiles[profile.name] = profile
    return ModelCatalog(profiles=profiles, aliases=dict(data.get("aliases", {})))
