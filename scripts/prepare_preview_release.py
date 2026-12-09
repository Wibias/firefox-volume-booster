#!/usr/bin/env python3
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import zipfile


def prepare(root, artifacts, output, previous):
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    slug = json.loads((root / "build-files.json").read_text(encoding="utf-8"))["slug"]
    version = manifest["version"]
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) or not re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", version, re.ASCII):
        raise ValueError("Invalid release slug or version")
    prior = json.loads(previous.read_text(encoding="utf-8"))["version"] if previous else None
    if prior == version:
        print("changed=false")
        return
    if prior is not None and tuple(map(int, version.split("."))) <= tuple(map(int, prior.split("."))):
        raise ValueError("Release version must increase")
    text = (root / "CHANGELOG.md").read_text(encoding="utf-8")
    match = re.search(rf"^## {re.escape(version)}(?: \([^\n]*\))?[ \t]*\n([^\n]*(?:\n(?!## )[^\n]*)*)", text, re.M)
    if not match or not match[1].strip():
        if prior is None:
            print("changed=false")
            return
        raise ValueError(f"No changelog entries for {version}")
    stem = f"{slug}-{version}"
    xpi = artifacts / f"{stem}.xpi"
    checksum = artifacts / f"{stem}.xpi.sha256"
    commit = artifacts / "SOURCE_COMMIT.txt"
    if checksum.read_text(encoding="ascii").strip() != f"{hashlib.sha256(xpi.read_bytes()).hexdigest()}  {xpi.name}":
        raise ValueError("XPI checksum mismatch")
    with zipfile.ZipFile(xpi) as z:
        if z.testzip() is not None or json.loads(z.read("manifest.json"))["version"] != version:
            raise ValueError("XPI integrity or version mismatch")
    if not re.fullmatch(r"[0-9a-f]{40}", commit.read_text(encoding="ascii").strip()):
        raise ValueError("Invalid source revision")
    zip_name = f"{stem}.zip"
    output.mkdir(parents=True, exist_ok=True)
    (output / "release-notes.md").write_text(
        "Unsigned preview for temporary testing. Download the XPI directly or use the ZIP bundle. This is not a signed AMO release.\n\n" + match[1].strip() + "\n",
        encoding="utf-8", newline="\n"
    )
    with zipfile.ZipFile(output / zip_name, "x", zipfile.ZIP_DEFLATED) as z:
        for path in (xpi, checksum, commit):
            z.write(path, path.name)
    for path in (xpi, checksum):
        shutil.copyfile(path, output / path.name)
    print(f"changed={'true' if prior else 'false'}")
    print(f"tag=v{version}")
    print(f"zip={zip_name}")
    print(f"xpi={xpi.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Prepare a versioned unsigned GitHub preview from verified CI artifacts.")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    try:
        prepare(args.root, args.artifacts, args.output, args.previous)
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"Release preparation failed: {error}")
