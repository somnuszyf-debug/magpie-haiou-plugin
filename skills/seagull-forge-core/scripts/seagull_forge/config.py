from __future__ import annotations

import json
import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


DEFAULT_CONFIG = Path(__file__).resolve().parents[2] / "configs" / "forge.toml"


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig", errors="replace")


def load_config(path: str | Path | None = None) -> dict[str, Any]:
    cfg_path = Path(path) if path else Path(os.environ.get("SEAGULL_FORGE_CONFIG", DEFAULT_CONFIG))
    if not cfg_path.exists():
        return {}
    with cfg_path.open("rb") as fh:
        return tomllib.load(fh)


@dataclass(slots=True)
class PackageSnapshot:
    root: Path
    mode: str
    product: str
    version: str
    system_prompt: Path | None
    agents: Path | None
    skills_dir: Path | None
    package_json: Path | None
    package_data: dict[str, Any] = field(default_factory=dict)

    def read_system_prompt(self) -> str:
        return _read_text(self.system_prompt) if self.system_prompt and self.system_prompt.exists() else ""

    def read_agents(self) -> str:
        return _read_text(self.agents) if self.agents and self.agents.exists() else ""


def _first_existing(*paths: Path | None) -> Path | None:
    for p in paths:
        if p and p.exists():
            return p
    return None


def detect_package(root: str | Path | None = None) -> PackageSnapshot:
    """Detect either an installed Codex home or a decrypted Seagull payload."""
    if root:
        root_path = Path(root).expanduser().resolve()
    else:
        candidates = [Path.home() / ".codex"]
        candidates += list(Path.cwd().glob("**/payload_decrypted"))
        root_path = candidates[0]
        for p in candidates:
            if p.exists():
                root_path = p
                break

    if not root_path.exists():
        raise FileNotFoundError(f"package root not found: {root_path}")

    pkg_json = _first_existing(root_path / "PACKAGE.json", root_path / "package.json")
    payload_mode = (root_path / "codex").is_dir() or pkg_json is not None

    if payload_mode:
        system_prompt = _first_existing(root_path / "codex" / "system-prompt.md", root_path / "system-prompt.md")
        agents = _first_existing(root_path / "codex" / "AGENTS.md", root_path / "AGENTS.md")
        skills_dir = _first_existing(root_path / "skills")
        mode = "payload"
    else:
        system_prompt = _first_existing(root_path / "system-prompt.md")
        agents = _first_existing(root_path / "AGENTS.md")
        skills_dir = _first_existing(root_path / "skills")
        mode = "codex-home"

    data: dict[str, Any] = {}
    if pkg_json and pkg_json.exists():
        try:
            data = json.loads(_read_text(pkg_json))
        except json.JSONDecodeError:
            data = {}

    product = str(data.get("product") or "Seagull Codex")
    version = str(data.get("version") or ("installed" if mode == "codex-home" else "unknown"))
    return PackageSnapshot(
        root=root_path,
        mode=mode,
        product=product,
        version=version,
        system_prompt=system_prompt,
        agents=agents,
        skills_dir=skills_dir,
        package_json=pkg_json,
        package_data=data,
    )
