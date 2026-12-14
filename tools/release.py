"""Check the public sources and build a reproducible Workspace Grid archive."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = {
    "LICENSE", "README.md", "SECURITY.md", "STREAMING.md", "Geist-OFL.txt",
    "grid.png", "tsconfig.json", "empty.workspace-grid", "orca-plugin.json",
    ".gitignore", ".gitattributes", "editor/main.ts", "editor/Geist-Variable.woff2",
    "editor/monaco-local.mjs", "editor/monaco-assets.mjs", "editor/monaco-local.d.mts",
    "editor/rich-local.mjs", "editor/rich-local.d.mts",
    "MONACO-NOTICES.txt", "RICH-NOTICES.txt",
    "worker/entry.mjs", "editor/md-math.mjs", "editor/md-diagram.mjs", "MD-NOTICES.txt",
    "editor/md-math.d.mts", "editor/md-diagram.d.mts",
    "worker/main.mjs", "worker/cli.mjs", "worker/local.mjs",
}
FOLDERS = {"editor": {".ts", ".woff2"}, "worker": {".mjs"}, "docs": {".md", ".png"}}
RETIRED_WORKERS = {
    "auto-pair", "mac-pair", "stream", "stream-client", "stream-runtime",
    "stream-text", "live-append", "welcome",
}
RETIRED_ACCESS = re.compile(
    rb"osascript|AXUIElement|orca://pair|grid-local-v1:|grid\.(?:stream|welcome)\b"
)
PRIVATE_METHOD = re.compile(
    rb"""["'`]((?:agentSession(?:Attachment)?|files|pairing|session\.tabs)\.[^"'\s`]*)["'`]"""
)
DISCLOSED_READS = {
    b"agentSession.history", b"agentSession.item", b"agentSession.find",
    b"agentSessionAttachment.read", b"agentSessionAttachment.readTextChunk", b"files.readChatImage",
}
PRIVATE_PATH = re.compile(
    rb"""(?i)(?:^|[\s"'=:(\[])(?:/Users/|/home/|[a-z]:[\\/]+Users[\\/]+)([\w.-]+)"""
)
SECRET = re.compile(
    rb"""(?i)-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"""
    rb"""|(?:orca://pair(?:\?code=|#)|grid-local-v1:)[A-Za-z0-9_-]{12,}"""
    rb"""|(?:\bsk-|\bgh[pousr]_|\bgithub_pat_|\bxox[baprs]-)[A-Za-z0-9_-]{20,}"""
    rb"""|\bAKIA[A-Z0-9]{16}\b|https?://(?!a:b@example\.org\b)[^/\s:@]+:[^/\s@]+@"""
    rb"""|\bBearer\s+[A-Za-z0-9_.+/=-]{16,}"""
    rb"""|(?:api[-_]?key|auth[-_]?token|device[-_]?token|password|client[-_]?secret)["']?\s*[:=]\s*["'][\w./+=-]{16,}"""
)


def check_file(name, data):
    parts = name.lower().split("/")
    leaf = parts[-1]
    if ("\\" in name or any(ord(c) < 32 for c in name)
            or any(p in {"", ".", "..", ".git", ".orca", "node_modules", "__pycache__", "dist"} for p in parts)
            or leaf in {".env", ".ds_store", ".npmrc", "auth.json", "orca-runtime.json", "id_rsa", "id_ed25519"}
            or leaf.startswith(".env.") or leaf.endswith((".pem", ".key", ".p12", ".db", ".sqlite"))
            or (leaf.endswith(".workspace-grid") and name != "empty.workspace-grid")):
        raise ValueError(f"Private or unsupported file: {name!r}")
    if SECRET.search(data) or SECRET.search(name.encode()):
        raise ValueError(f"Possible credential in {name!r}")
    for user in PRIVATE_PATH.findall(data):
        if ".test." not in leaf or user not in (b"example", b"test"):
            raise ValueError(f"Personal path in {name!r}")
    if parts[0] == "worker" and leaf.partition(".")[0] in RETIRED_WORKERS:
        raise ValueError(f"Retired worker in release: {name!r}")
    plugin_code = (parts[0] == "worker" and leaf.endswith(".mjs")) or (
        parts[0] == "editor" and leaf.endswith(".ts")
    )
    if plugin_code and not leaf.endswith((".test.mjs", ".test.ts")):
        if RETIRED_ACCESS.search(data) or set(PRIVATE_METHOD.findall(data)) - DISCLOSED_READS:
            raise ValueError(f"Retired access or undisclosed private method in {name!r}")


def read_file(root, name):
    path = root / name
    if path.resolve() != path or not path.is_file():
        raise ValueError(f"Missing file or symlink: {name!r}")
    data = path.read_bytes()
    check_file(name, data)
    return data


def check_index(root):
    if not (root / ".git").exists():
        return None

    def git(*args):
        return subprocess.check_output(["git", "-C", str(root), *args])

    tracked = set()
    for line in git("ls-files", "--stage", "-z").split(b"\0"):
        if not line:
            continue
        meta, name = line.decode("utf-8").split("\t", 1)
        mode, oid, stage = meta.split()
        if mode not in ("100644", "100755") or stage != "0":
            raise ValueError(f"Symlink, submodule or unresolved conflict: {name!r}")
        data = read_file(root, name)
        # Also scan staged content when a later working-tree edit masked a leak.
        blob = b"blob %d\0" % len(data) + data
        if hashlib.new("sha1" if len(oid) == 40 else "sha256", blob).hexdigest() != oid:
            check_file(name, git("cat-file", "blob", oid))
        tracked.add(name)
    return tracked


def collect(root):
    root = root.resolve()
    tracked = check_index(root)
    names = REQUIRED.copy()
    for folder, suffixes in FOLDERS.items():
        path = root / folder
        if path.is_symlink():
            raise ValueError(f"Symlink in package: {folder}")
        if path.exists():
            for f in path.iterdir():
                if f.suffix in suffixes and not f.name.startswith("."):
                    names.add(f.relative_to(root).as_posix())
    files = {name: read_file(root, name) for name in sorted(names)}
    if tracked is not None and names - tracked:
        raise ValueError(f"Untracked release files: {sorted(names - tracked)!r}")
    manifest = json.loads(files["orca-plugin.json"])
    version = manifest.get("version")
    if (manifest.get("id") != "workspace-grid" or manifest.get("main") != "worker/entry.mjs"
            or not isinstance(version, str)
            or not re.fullmatch(r"\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?", version, re.ASCII)):
        raise ValueError("Invalid Workspace Grid manifest or version")
    if json.loads(files["empty.workspace-grid"]) != {"version": 1, "slots": [None] * 3, "splits": {}}:
        raise ValueError("Grid template must contain three empty slots")
    return version, files


def build(root, check=False):
    version, files = collect(root)
    name = f"Workspace-Grid-Plugin-{version}.zip"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for member, data in files.items():
            info = zipfile.ZipInfo(member, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
    with zipfile.ZipFile(buffer) as archive:
        if archive.namelist() != list(files) or any(archive.read(k) != v for k, v in files.items()):
            raise ValueError("Archive does not match source files")
    data = buffer.getvalue()
    digest = hashlib.sha256(data).hexdigest()
    checksum = f"{digest}  {name}\n"
    if not check:
        dist = root / "dist"
        if dist.is_symlink():
            raise ValueError("Output directory is a symlink")
        dist.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dist) as stage:
            for n, contents in [(name, data), (name + ".sha256", checksum.encode())]:
                tmp = Path(stage) / n
                tmp.write_bytes(contents)
                tmp.replace(dist / n)
                if (dist / n).read_bytes() != contents:
                    raise ValueError(f"Verification failed: {n}")
    return checksum


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check in memory without writing dist/")
    try:
        print(build(ROOT, parser.parse_args().check), end="")
    except (OSError, ValueError, subprocess.CalledProcessError, zipfile.BadZipFile) as exc:
        raise SystemExit(str(exc)) from None
