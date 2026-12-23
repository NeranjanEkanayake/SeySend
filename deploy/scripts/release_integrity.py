"""Run only from an independently reviewed, root-owned copy on the installation host."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile

KEYRING = "/etc/seysend/release-approvers.gpg"
REQUIRED = {"BUILD", "RELEASE", "IMAGE_ID", "backend.tar", "deploy/web/index.html",
            "deploy/docker-compose.yml", "deploy/Caddyfile", "deploy/release.Dockerfile",
            *("deploy/scripts/" + f for f in ("deploy.sh", "backup-release.sh",
                                              "rollback.sh", "meta-readonly.cjs",
                                              "validate_runtime_env.py"))}


def require(ok):
    if not ok:
        raise ValueError("Release integrity check failed")


def regular(p):
    info = p.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)


def digest(stream):
    return hashlib.file_digest(stream, "sha256").hexdigest()


def manifest(rows):
    return (json.dumps(rows, sort_keys=True, separators=(",", ":")) + "\n").encode()


def allowed(name):
    parts = name.split("/")
    require(all(p and p not in (".", "..") and not p.startswith(".env") for p in parts))
    require(not re.search(r"[\x00-\x1f\x7f\\:]", name))
    require(name in REQUIRED or name.startswith("deploy/web/") or
            re.fullmatch(r"migrations/([0-9]{14}_[a-z0-9_]+/migration\.sql|migration_lock\.toml)", name))


def entries(root):
    # Propagate directory access failures instead of silently skipping a subtree.
    for p in root.iterdir():
        yield p
        if stat.S_ISDIR(p.lstat().st_mode):
            yield from entries(p)


def inventory(root):
    require(stat.S_ISDIR(root.lstat().st_mode))
    rows, dirs = {}, set()
    for p in entries(root):
        name = p.relative_to(root).as_posix()
        if stat.S_ISDIR(p.lstat().st_mode):
            dirs.add(name)
            continue
        regular(p)
        if name != "FILES":
            allowed(name)
            with p.open("rb") as src:
                rows[name] = digest(src)
    require(REQUIRED <= rows.keys())
    require(dirs == {str(parent).replace("\\", "/") for n in rows for parent in Path(n).parents if str(parent) != "."})
    return manifest(rows)


def header(name, size):
    entry = tarfile.TarInfo(name)
    entry.mode = 0o600
    entry.size = size
    return entry.tobuf(tarfile.USTAR_FORMAT)


def build(root, archive):
    data = inventory(root)
    with (root / "FILES").open("xb") as f:
        f.write(data)
    with archive.open("xb") as out, gzip.GzipFile(filename="", fileobj=out, mode="wb", mtime=0) as gz:
        for name in ["FILES", *json.loads(data)]:
            p = root / name
            size = p.stat().st_size
            gz.write(header(name, size))
            with p.open("rb") as f:
                shutil.copyfileobj(f, gz)
            gz.write(bytes(-size % 512))
        gz.write(bytes(1024))


def scan(stream, root=None):
    # Accept only the builder's canonical regular-file headers. No PAX, GNU
    # extensions, aliases, directories, link records or second tar stream.
    stream.seek(0)
    rows = {}
    with gzip.GzipFile(fileobj=stream) as gz:
        while True:
            block = gz.read(512)
            if block == bytes(512):
                require(gz.read(513) == bytes(512))
                break
            item = tarfile.TarInfo.frombuf(block, "utf-8", "strict")
            name, size = item.name, item.size
            require(size >= 0 and block == header(name, size))
            if name == "FILES":
                require(not rows and size <= 16 * 1024 * 1024)
            else:
                allowed(name)
                require("FILES" in rows and name not in rows)
            if name == "RELEASE":
                require(size == 41)
            h = hashlib.sha256()
            content = bytearray()
            dest = None
            if root:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                dest = path.open("xb")
            try:
                left = size
                while left:
                    chunk = gz.read(min(left, 1024 * 1024))
                    require(chunk)
                    left -= len(chunk)
                    h.update(chunk)
                    if name in ("FILES", "RELEASE"):
                        content.extend(chunk)
                    if dest:
                        dest.write(chunk)
            finally:
                if dest:
                    dest.close()
            require(gz.read(-size % 512) == bytes(-size % 512))
            rows[name] = h.hexdigest()
            if name == "FILES":
                trusted = bytes(content)
            if name == "RELEASE":
                revision = bytes(content)
    require(REQUIRED <= rows.keys() and "FILES" in rows)
    del rows["FILES"]
    require(trusted == manifest(rows))
    return trusted, revision


def verify(directory, sha, extract=False, keyring=KEYRING):
    require(re.fullmatch("[0-9a-f]{40}", sha))
    archive = directory / "messenger.tar.gz"
    approval = directory / "approval.txt"
    signature = directory / "approval.txt.sig"
    for p in (archive, approval, signature):
        regular(p)
    subprocess.run(["gpgv", "--keyring", str(keyring), str(signature), str(approval)], check=True)
    root = directory / "package"
    with archive.open("rb") as src:
        require(approval.read_bytes() == f"{sha} {digest(src)}\n".encode())
        trusted, revision = scan(src)
        require(revision == (sha + "\n").encode())
        if extract:
            root.mkdir(mode=0o700)
            require(scan(src, root) == (trusted, revision))
    require(inventory(root) == trusted and (root / "FILES").read_bytes() == trusted)


if __name__ == "__main__":
    os.umask(0o077)
    base = Path.cwd()
    if sys.argv[1:] == ["build"]:
        build(base / "package", base / "messenger.tar.gz")
    else:
        action, sha = sys.argv[1:]
        require(action in ("extract", "verify"))
        verify(base, sha, action == "extract")
    print("PASS release", sys.argv[1])
