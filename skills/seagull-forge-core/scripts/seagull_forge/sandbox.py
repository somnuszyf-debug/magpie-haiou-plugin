from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence


DEFAULT_ALLOW = {
    "python", "python3", "py", "node", "npx", "npm", "git", "rg", "grep", "findstr", "find",
    "powershell", "pwsh", "cmd", "bash", "sh", "7z", "tar", "unzip", "file", "strings",
    "objdump", "readelf", "nm", "checksec", "curl", "wget", "gcc", "clang", "cl", "cmake",
    "rustc", "cargo", "go", "javac", "java", "dotnet", "docker", "podman", "gitleaks", "cosign",
}


@dataclass(slots=True)
class SandboxPolicy:
    allow: set[str]
    timeout_seconds: int = 20
    max_output_chars: int = 20000
    cwd_jail: Path | None = None
    allow_network: bool = False

    @classmethod
    def from_config(cls, config: dict) -> "SandboxPolicy":
        cfg = config.get("sandbox", {})
        return cls(
            allow=set(DEFAULT_ALLOW),
            timeout_seconds=int(cfg.get("timeout_seconds", 20)),
            max_output_chars=int(cfg.get("max_output_chars", 20000)),
            cwd_jail=Path(cfg["cwd_jail"]).expanduser().resolve() if cfg.get("cwd_jail") else None,
            allow_network=bool(cfg.get("allow_network", False)),
        )


@dataclass(slots=True)
class SandboxResult:
    ok: bool
    returncode: int | None
    stdout: str
    stderr: str
    command: list[str]
    note: str = ""

    def to_dict(self) -> dict:
        return {
            "ok": self.ok,
            "returncode": self.returncode,
            "stdout": self.stdout,
            "stderr": self.stderr,
            "command": self.command,
            "note": self.note,
        }


def _resolve_cwd(policy: SandboxPolicy, cwd: str | Path | None) -> Path:
    base = Path(cwd).expanduser().resolve() if cwd else (policy.cwd_jail or Path.cwd())
    if policy.cwd_jail is not None and not str(base).lower().startswith(str(policy.cwd_jail).lower()):
        raise ValueError(f"cwd escapes sandbox jail: {base}")
    return base


def run(command: Sequence[str], policy: SandboxPolicy, cwd: str | Path | None = None, env: dict[str, str] | None = None) -> SandboxResult:
    if not command:
        return SandboxResult(False, None, "", "", list(command), "empty command")
    exe = Path(command[0]).name.lower().replace(".exe", "")
    if exe not in policy.allow:
        return SandboxResult(False, None, "", "", list(command), f"executable not allowlisted: {exe}")
    try:
        resolved_cwd = _resolve_cwd(policy, cwd)
    except ValueError as exc:
        return SandboxResult(False, None, "", "", list(command), str(exc))
    child_env = os.environ.copy()
    child_env.update(env or {})
    try:
        proc = subprocess.run(
            list(command),
            cwd=str(resolved_cwd),
            env=child_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=policy.timeout_seconds,
            shell=False,
        )
        stdout = proc.stdout[-policy.max_output_chars:]
        stderr = proc.stderr[-policy.max_output_chars:]
        return SandboxResult(proc.returncode == 0, proc.returncode, stdout, stderr, list(command))
    except subprocess.TimeoutExpired as exc:
        return SandboxResult(False, None, (exc.stdout or "")[-policy.max_output_chars:], (exc.stderr or "")[-policy.max_output_chars:], list(command), f"timeout after {policy.timeout_seconds}s")
    except Exception as exc:
        return SandboxResult(False, None, "", "", list(command), repr(exc))
