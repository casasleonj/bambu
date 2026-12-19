#!/usr/bin/env python3
"""Package/verify a synthetic standalone build for one CI run attempt."""
import argparse
import base64
import binascii
import hashlib
import json
import os
import platform
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile

ARCHIVE = "standalone.tar.gz"
MANIFEST = "manifest.json"
MAX_FILES = 100_000
MAX_BYTES = 1_500_000_000
MAX_MANIFEST_BYTES = 32_768
# Do not accept (or strip) compiled data for new routes by default.
STATIC_ROUTES = {"/serwist/sw.js", "/serwist/sw.js.map", "/_not-found", "/_global-error", "/404", "/500"}
STATIC_PATTERNS = {"/serwist/[path]"}
NEXT_METADATA = {
    "BUILD_ID", "app-path-routes-manifest.json", "build-manifest.json", "export-marker.json",
    "images-manifest.json", "package.json", "prerender-manifest.json", "react-loadable-manifest.json",
    "required-server-files.json", "routes-manifest.json", "fallback-build-manifest.json",
    "next-font-manifest.json", "next-server.js.nft.json", "next-minimal-server.js.nft.json",
}
REQUIRED = {"server.js", "package.json", ".next/BUILD_ID", ".next/prerender-manifest.json"}
FORBIDDEN_BYTES = (b"bambu-build-only-",)
PRIVATE_PEM = re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----\r?\n[A-Za-z0-9+/]{16}")
PRERENDER = ".next/prerender-manifest.json"
ACTION_MANIFEST = ".next/server/server-reference-manifest.json"
ACTION_MANIFEST_JS = ".next/server/server-reference-manifest.js"


def framework_keys(root):
    """Read (without logging) keys Next generated in a build with no supplied real credentials.

    They are ephemeral fixture material, not copied from the repository, dotenv,
    Actions secret contexts or runtime credentials. Fail on a new output shape.
    """
    tokens = {}
    preview = json.loads((root / PRERENDER).read_text()).get("preview")
    if preview is not None:
        for key, length in (("previewModeId", 32), ("previewModeSigningKey", 64),
                            ("previewModeEncryptionKey", 64)):
            value = preview.get(key)
            check(isinstance(value, str) and re.fullmatch(rf"[0-9a-f]{{{length}}}", value),
                  "unexpected shape of ephemeral preview manifest")
            tokens[value.encode()] = {PRERENDER}
    action = root / ACTION_MANIFEST
    if action.exists():
        check(not action.is_symlink() and action.is_file(), "unexpected action manifest file")
        raw = json.loads(action.read_text()).get("encryptionKey")
        try:
            check(isinstance(raw, str) and len(base64.b64decode(raw, validate=True)) in {16, 24, 32},
                  "unexpected shape of ephemeral Action manifest")
        except binascii.Error as error:
            raise ValueError("unexpected shape of ephemeral Action manifest") from error
        tokens[raw.encode()] = {ACTION_MANIFEST, ACTION_MANIFEST_JS}
    return tokens


def check(ok, why):
    if not ok:
        raise ValueError(why)


def identity():
    env = os.environ
    candidate = env["GITHUB_SHA"]
    check(re.fullmatch(r"[0-9a-f]{40}", candidate), "invalid GitHub checkout SHA")
    check(subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == candidate,
          "checkout does not match GitHub SHA")
    run, attempt = env["GITHUB_RUN_ID"], env["GITHUB_RUN_ATTEMPT"]
    check(run.isdecimal() and attempt.isdecimal(), "invalid run identity")
    flag = env.get("NEXT_PUBLIC_PEDIDOS_V2", "")
    check(flag in ("", "true"), "unexpected Next build profile")
    node = subprocess.check_output(["node", "-p", "process.version"], text=True).strip()
    lock = Path("package-lock.json").read_bytes()
    check(lock == subprocess.check_output(["git", "show", "HEAD:package-lock.json"]),
          "npm changed package-lock.json or checkout identity")
    return {
        "version": 1, "sha": candidate, "run_id": run, "attempt": attempt,
        "repository": env["GITHUB_REPOSITORY"], "workflow": env["GITHUB_WORKFLOW_REF"],
        "node": node, "platform": platform.system(), "architecture": platform.machine(),
        "runner_image": env.get("ImageOS", ""), "distro": platform.freedesktop_os_release()["VERSION_ID"],
        "libc": list(platform.libc_ver()),
        "lock_sha256": hashlib.sha256(lock).hexdigest(),
        "build_env": {
            "NODE_ENV": "production", "TZ": "America/Bogota", "NEXT_PUBLIC_PEDIDOS_V2": flag,
            "NEXT_PUBLIC_OTHER": "unset",
        },
    }


def safe_name(name, directory=False):
    components = name.split("/")
    check(not any(p in ("", ".", "..") for p in components) and "\\" not in name and
          all(ord(c) >= 32 and ord(c) < 127 for c in name), "invalid artifact path")
    for p in components:
        low = p.lower()
        check(not low.startswith(".env") and not low.endswith((".pem", ".key", ".p12", ".pfx")) and
              low not in {".git", ".npmrc", ".netrc", ".ssh", "credentials.json", "secrets.json"},
              "forbidden file in artifact")
    top = components[0]
    if directory:
        allowed = top in {"public", "node_modules"} or (
            top == ".next" and (len(components) == 1 or components[1] in {"server", "static"}))
    else:
        allowed = (name in {"server.js", "package.json"} or
                   top in {"public", "node_modules"} and len(components) >= 2 or
                   top == ".next" and (len(components) == 2 and components[1] in NEXT_METADATA or
                                       len(components) >= 3 and components[1] in {"server", "static"}))
    check(allowed, "standalone path outside allowlist")


def verify_prerender(path):
    check(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_MANIFEST_BYTES,
          "unexpected prerender manifest file")
    manifest = json.loads(path.read_text())
    routes, patterns = manifest["routes"], manifest["dynamicRoutes"]
    check(isinstance(routes, dict) and isinstance(patterns, dict) and
          routes.keys() <= STATIC_ROUTES and patterns.keys() <= STATIC_PATTERNS,
          "unexpected prerendered routes: review whether output could embed data")


def scanned(source, dest=None, excluded_tokens=()):
    overlap = b""
    while chunk := source.read(1024 * 1024):
        data = overlap + chunk
        check(not any(marker in data for marker in (*FORBIDDEN_BYTES, *excluded_tokens)) and
              not PRIVATE_PEM.search(data), "credential marker outside allowed synthetic framework metadata")
        overlap = data[-256:]
        if dest is not None:
            dest.write(chunk)


def archive_sha(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def pack(root, out, metadata):
    check(root.is_dir() and not root.is_symlink(), "standalone root missing or symbolic")
    verify_prerender(root / PRERENDER)
    framework = framework_keys(root)
    out.mkdir(mode=0o700)
    paths, total = set(), 0
    with tarfile.open(out / ARCHIVE, "w:gz", compresslevel=3, format=tarfile.GNU_FORMAT) as tf:
        for p in sorted(root.rglob("*")):
            mode = p.lstat().st_mode
            directory = stat.S_ISDIR(mode)
            check(directory or (stat.S_ISREG(mode) and p.stat().st_nlink >= 1),
                  "symbolic links or special entries not permitted")
            name = p.relative_to(root).as_posix()
            safe_name(name, directory)
            info = tarfile.TarInfo(name)
            info.type = tarfile.DIRTYPE if directory else tarfile.REGTYPE
            info.mode = (0o755 if (directory or mode & 0o111) else 0o644)
            info.size = 0 if directory else p.stat().st_size
            total += info.size
            paths.add(name)
            check(len(paths) <= MAX_FILES and total <= MAX_BYTES, "build exceeds pilot size limit")
            if directory:
                tf.addfile(info)
            else:
                with p.open("rb") as src:
                    scanned(src, excluded_tokens=tuple(k for k, allowed in framework.items() if name not in allowed))
                    src.seek(0)
                    tf.addfile(info, src)
    check(REQUIRED <= paths and "public" in paths and ".next/static" in paths, "incomplete build")
    digest = archive_sha(out / ARCHIVE)
    (out / MANIFEST).write_text(json.dumps({"identity": metadata, "archive_sha256": digest},
                                           sort_keys=True, separators=(",", ":")) + "\n")


def unpack(out, root, metadata):
    check(out.is_dir() and {p.name for p in out.iterdir()} == {ARCHIVE, MANIFEST},
          "artifact did not contain exactly archive + manifest")
    mf, archive = out / MANIFEST, out / ARCHIVE
    check(all(p.is_file() and not p.is_symlink() for p in (mf, archive)) and
          mf.stat().st_size <= MAX_MANIFEST_BYTES and archive.stat().st_size <= MAX_BYTES,
          "invalid file or artifact size")
    stored = json.loads(mf.read_text())
    check(isinstance(stored, dict) and stored.keys() == {"identity", "archive_sha256"} and
          stored["identity"] == metadata, "artifact identity does not match this build and run attempt")
    check(stored["archive_sha256"] == archive_sha(archive), "artifact checksum mismatch")
    check(not root.exists() and not root.is_symlink(), "destination must be pristine")
    root.parent.mkdir(parents=True, exist_ok=True)
    check(not root.parent.is_symlink(), "destination parent cannot be a symlink")
    # Build in a disposable sibling; expose it only after every member and prerender manifest pass.
    with tempfile.TemporaryDirectory(prefix="verify-standalone-", dir=root.parent) as tmp:
        dest = Path(tmp)
        paths, total = set(), 0
        with tarfile.open(archive, "r|gz") as tf:
            for item in tf:
                check(item.type in (tarfile.DIRTYPE, tarfile.REGTYPE) and
                      not item.pax_headers and 0 <= item.size <= MAX_BYTES,
                      "symbolic links or special tar entries not permitted")
                directory = item.type == tarfile.DIRTYPE
                check(not directory or item.size == 0, "directory contains data")
                safe_name(item.name, directory)
                check(item.name not in paths, "duplicate artifact path")
                paths.add(item.name)
                total += item.size
                check(len(paths) <= MAX_FILES and total <= MAX_BYTES, "build exceeds pilot size limit")
                dst = dest / item.name
                if directory:
                    dst.mkdir(parents=True, exist_ok=True)
                else:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    with tf.extractfile(item) as src, dst.open("xb") as writer:
                        scanned(src, writer)
                    dst.chmod(0o755 if item.mode & 0o111 else 0o644)
        check(REQUIRED <= paths and "public" in paths and ".next/static" in paths, "incomplete build")
        verify_prerender(dest / PRERENDER)
        framework = framework_keys(dest)
        for name in paths:
            p = dest / name
            if p.is_file():
                with p.open("rb") as src:
                    scanned(src, excluded_tokens=tuple(k for k, allowed in framework.items() if name not in allowed))
        shutil.move(tmp, root)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("direction", choices=["pack", "unpack"])
    parser.add_argument("--artifact", type=Path, required=True)
    parser.add_argument("--standalone", type=Path, default=Path(".next/standalone"))
    args = parser.parse_args()
    try:
        if args.direction == "pack":
            pack(args.standalone, args.artifact, identity())
        else:
            unpack(args.artifact, args.standalone, identity())
    except (ValueError, KeyError, OSError, tarfile.TarError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Shared E2E build refused: {error}\n")


if __name__ == "__main__":
    main()
