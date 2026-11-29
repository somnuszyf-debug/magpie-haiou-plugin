from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


@dataclass(slots=True)
class BackupResult:
    label: str
    root: Path
    manifest: Path
    files: list[dict[str, str]]

    def to_dict(self) -> dict:
        return {
            "label": self.label,
            "root": str(self.root),
            "manifest": str(self.manifest),
            "files": self.files,
        }


def backup_files(paths: Iterable[str | Path], backup_root: str | Path, label: str | None = None) -> BackupResult:
    stamp = label or time.strftime("%Y%m%d-%H%M%S")
    root = Path(backup_root).expanduser().resolve() / stamp
    if root.exists():
        root = root.with_name(root.name + "-" + str(int(time.time())))
    root.mkdir(parents=True, exist_ok=False)
    files: list[dict[str, str]] = []
    for raw in paths:
        path = Path(raw).expanduser().resolve()
        if not path.exists():
            continue
        rel = path.name
        # Avoid collisions if two managed files share a basename.
        target = root / rel
        if target.exists():
            target = root / (path.parent.name + "-" + rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        files.append({"source": str(path), "backup": str(target), "sha256": sha256_file(path)})
    manifest = root / "manifest.json"
    manifest.write_text(json.dumps({"label": stamp, "files": files}, ensure_ascii=False, indent=2), encoding="utf-8")
    return BackupResult(label=stamp, root=root, manifest=manifest, files=files)


def restore_manifest(manifest_path: str | Path) -> list[dict[str, str]]:
    manifest = Path(manifest_path).expanduser().resolve()
    data = json.loads(manifest.read_text(encoding="utf-8"))
    restored: list[dict[str, str]] = []
    for item in data.get("files", []):
        source = Path(item["source"]).expanduser().resolve()
        backup = Path(item["backup"]).expanduser().resolve()
        if not backup.exists():
            raise FileNotFoundError(f"backup missing: {backup}")
        source.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(backup, source)
        restored.append({"restored": str(source), "from": str(backup), "sha256": sha256_file(source)})
    return restored


def atomic_write_text(target: str | Path, text: str, backup_root: str | Path | None = None, label: str | None = None) -> dict:
    path = Path(target).expanduser().resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    backup = None
    if path.exists() and backup_root:
        backup_result = backup_files([path], backup_root, label)
        backup = backup_result.to_dict()
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
    return {"path": str(path), "sha256": sha256_file(path), "backup": backup}


def verify_files(paths: Iterable[str | Path]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for raw in paths:
        path = Path(raw).expanduser().resolve()
        out.append({"path": str(path), "exists": str(path.exists()).lower(), "sha256": sha256_file(path) if path.exists() else ""})
    return out
