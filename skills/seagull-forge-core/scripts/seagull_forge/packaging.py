from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import zipfile
from pathlib import Path
from typing import Iterable


EXCLUDE_DIRS = {".git", ".venv", "venv", "__pycache__", ".pytest_cache", "node_modules", "state", "logs"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def iter_files(root: Path) -> Iterable[Path]:
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        if any(part in EXCLUDE_DIRS for part in path.relative_to(root).parts):
            continue
        yield path


def build_zip(root: str | Path, out_zip: str | Path) -> dict:
    root_path = Path(root).expanduser().resolve()
    out_path = Path(out_zip).expanduser().resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    files = list(iter_files(root_path))
    manifest = {
        "root": str(root_path),
        "file_count": len(files),
        "files": [{"path": str(p.relative_to(root_path)).replace("\\", "/"), "size": p.stat().st_size, "sha256": sha256_file(p)} for p in files],
    }
    manifest_path = root_path / "release-manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for p in files:
            zf.write(p, p.relative_to(root_path).as_posix())
        zf.write(manifest_path, "release-manifest.json")
    return {
        "zip": str(out_path),
        "bytes": out_path.stat().st_size,
        "sha256": sha256_file(out_path),
        "file_count": len(files),
        "manifest": str(manifest_path),
    }


def run_optional(cmd: list[str], cwd: str | Path | None = None, timeout: int = 60) -> dict:
    exe = shutil.which(cmd[0])
    if not exe:
        return {"ok": False, "skipped": True, "command": cmd, "reason": f"{cmd[0]} not installed"}
    try:
        proc = subprocess.run(cmd, cwd=str(cwd) if cwd else None, capture_output=True, text=True, timeout=timeout)
        return {"ok": proc.returncode == 0, "skipped": False, "returncode": proc.returncode, "stdout": proc.stdout[-4000:], "stderr": proc.stderr[-4000:]}
    except Exception as exc:
        return {"ok": False, "skipped": False, "error": repr(exc)}


def security_scan(root: str | Path) -> dict:
    root_path = Path(root).expanduser().resolve()
    results: dict[str, dict] = {}
    results["gitleaks"] = run_optional(["gitleaks", "detect", "--source", str(root_path), "--no-banner"], cwd=root_path)
    results["trufflehog"] = run_optional(["trufflehog", "filesystem", str(root_path), "--json"], cwd=root_path)
    return results
