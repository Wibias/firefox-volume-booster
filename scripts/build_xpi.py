#!/usr/bin/env python3
"""Build an unsigned, versioned XPI from an explicit source allowlist."""

import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def safe_source(root, name):
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9._/-]+", name):
        raise ValueError(f"Invalid package path: {name!r}")
    path = PurePosixPath(name)
    if path.is_absolute() or path.as_posix() != name or any(p in (".", "..") for p in path.parts):
        raise ValueError(f"Unsafe package path: {name!r}")
    source = root
    for part in path.parts:
        source = source / part
        if source.is_symlink():
            raise ValueError(f"Symlink not allowed: {name}")
    if not source.is_file():
        raise ValueError(f"Missing package file: {name}")
    return source


def manifest_files(manifest):
    files = {"manifest.json"}
    files.update(manifest.get("icons", {}).values())
    action = manifest.get("action", {})
    icon = action.get("default_icon", {})
    files.update([icon] if isinstance(icon, str) else icon.values())
    for value in (action.get("default_popup"), manifest.get("options_ui", {}).get("page")):
        if value:
            files.add(value)
    files.update(manifest.get("background", {}).get("scripts", []))
    for script in manifest.get("content_scripts", []):
        files.update(script.get("js", []))
        files.update(script.get("css", []))
    for entry in manifest.get("web_accessible_resources", []):
        files.update(entry.get("resources", []))
    return files


def build(root, output_dir):
    root = root.resolve()
    config = json.loads(safe_source(root, "build-files.json").read_text(encoding="utf-8"))
    manifest = json.loads(safe_source(root, "manifest.json").read_text(encoding="utf-8"))
    slug, version, names = config["slug"], manifest["version"], config["files"]
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug):
        raise ValueError("Invalid package slug")
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}", version):
        raise ValueError("Invalid package version")
    if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
        raise ValueError("Package file list must contain strings")
    if len({n.casefold() for n in names}) != len(names):
        raise ValueError("Duplicate package paths (including case variants)")
    missing = manifest_files(manifest) - set(names)
    if missing:
        raise ValueError(f"Manifest references missing from allowlist: {sorted(missing)}")
    sources = [(name, safe_source(root, name)) for name in sorted(names)]
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{slug}-{version}.xpi"
    checksum = output.with_suffix(".xpi.sha256")
    if output.exists() or checksum.exists():
        raise FileExistsError(f"Refusing to overwrite {output} or its checksum")
    # ZIP_STORED avoids compressor/version differences. Stable paths, ordering,
    # timestamp and mode make the result reproducible from identical input bytes.
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, source in sources:
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_STORED
            archive.writestr(info, source.read_bytes())
    payload = buffer.getvalue()
    digest = hashlib.sha256(payload).hexdigest()
    with output.open("xb") as stream:
        stream.write(payload)
    with checksum.open("x", encoding="ascii", newline="\n") as stream:
        stream.write(f"{digest}  {output.name}\n")
    return output, digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    try:
        output, digest = build(ROOT, args.output_dir)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"Build failed: {error}", file=sys.stderr)
        return 1
    print(f"{digest}  {output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
