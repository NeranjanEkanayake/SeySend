"""Disposable local fixture. No release credentials, Docker or network."""
import gzip
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/scripts"))
import release_integrity as release

sha = "a" * 40
count = 0


def reject(label, fn):
    global count
    try:
        fn()
    except (ValueError, FileNotFoundError, tarfile.TarError, subprocess.CalledProcessError):
        count += 1
        print("PASS rejected", label)
        return
    raise AssertionError(label)


def fixture(d):
    root = d / "package"
    for name in release.REQUIRED | {"deploy/web/main.js"}:
        f = root / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes((sha + "\n").encode() if name == "RELEASE" else b"test")
    if len(sys.argv) == 2:
        shutil.copytree(sys.argv[1], root / "deploy/web", dirs_exist_ok=True)
        shutil.copytree(Path(__file__).resolve().parents[1] / "prisma/migrations", root / "migrations")
    archive = d / "messenger.tar.gz"
    release.build(root, archive)
    approval = d / "approval.txt"
    sig = d / "approval.txt.sig"
    key = d / "test.gpg"
    os.environ["GNUPGHOME"] = str(d / "gnupg")
    Path(os.environ["GNUPGHOME"]).mkdir(mode=0o700)
    if os.name == "nt" and shutil.which("cygpath"):
        os.environ["GNUPGHOME"] = subprocess.check_output(["cygpath", "-u", os.environ["GNUPGHOME"]], text=True).strip()
    gpg = ["gpg", "--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase", ""]
    subprocess.run(gpg + ["--quick-gen-key", "Fixture <fixture@example.invalid>", "ed25519", "sign", "1d"], check=True)
    key.write_bytes(subprocess.check_output(gpg + ["--export"]))

    if os.name == "nt" and shutil.which("cygpath"):
        key = subprocess.check_output(["cygpath", "-u", str(key)], text=True).strip()

    def sign(rev=sha):
        approval.write_bytes((rev + " " + hashlib.sha256(archive.read_bytes()).hexdigest() + "\n").encode())
        subprocess.run(gpg + ["--output", str(sig), "--detach-sign", str(approval)], check=True)

    def verify():
        release.verify(d, sha, keyring=key)

    sign()
    shutil.rmtree(root)
    release.verify(d, sha, True, key)
    verify()
    print("PASS detached signature, archive, extraction and recheck")
    reject("wrong approved commit", lambda: release.verify(d, "b" * 40, keyring=key))
    reject("wrong embedded commit", lambda: (sign("b" * 40), release.verify(d, "b" * 40, keyring=key)))
    sign()
    original = sig.read_bytes()
    sig.write_bytes(b"bad")
    reject("invalid signature", verify)
    sig.write_bytes(original)
    good = archive.read_bytes()
    archive.write_bytes(good + b"unexpected")
    reject("archive checksum", verify)
    archive.write_bytes(good)
    files = root / "FILES"
    trusted = files.read_bytes()
    extra = root / "deploy/web/extra.js"
    extra.write_bytes(b"extra")
    reject("unexpected JavaScript", verify)
    files.write_bytes(release.inventory(root))
    reject("extra JavaScript plus rewritten extracted manifest", verify)
    extra.unlink()
    reject("rewritten manifest", verify)
    files.write_bytes(trusted)
    main = root / "deploy/web/main.js"
    main.unlink()
    reject("missing asset", verify)
    main.write_bytes(b"edited")
    reject("changed asset", verify)
    main.write_bytes(b"test")
    os.link(main, d / "alias")
    reject("extracted hard link", verify)
    (d / "alias").unlink()
    verify()
    raw = gzip.decompress(good)
    for label, name, kind in [
        ("duplicate", "RELEASE", tarfile.REGTYPE), ("traversal", "deploy/web/../x", tarfile.REGTYPE),
        ("absolute", "/tmp/unexpected", tarfile.REGTYPE), ("backslash", "deploy/web/..\\x", tarfile.REGTYPE),
        ("symlink", "deploy/web/link", tarfile.SYMTYPE), ("hard link", "deploy/web/link", tarfile.LNKTYPE),
        ("FIFO", "deploy/web/pipe", tarfile.FIFOTYPE), ("secret", "deploy/web/.env", tarfile.REGTYPE),
        ("unlisted file", "deploy/web/add.js", tarfile.REGTYPE),
    ]:
        entry = tarfile.TarInfo(name)
        entry.mode = 0o600
        entry.type = kind
        if kind in (tarfile.LNKTYPE, tarfile.SYMTYPE):
            entry.linkname = "RELEASE"
        malformed = raw[:-1024] + entry.tobuf(tarfile.USTAR_FORMAT) + bytes(1024)
        reject(label, lambda: release.scan(io.BytesIO(gzip.compress(malformed))))
    reject("second tar stream", lambda: release.scan(io.BytesIO(gzip.compress(raw + raw))))
    reject("changed archived manifest", lambda: release.scan(io.BytesIO(gzip.compress(raw.replace(b'"BUILD"', b'"FAKES"', 1)))))
    shutil.rmtree(root)
    archive.write_bytes(gzip.compress(raw[:-1024] + release.header("RELEASE", 0) + bytes(1024)))
    sign()
    reject("signed duplicate before extraction", lambda: release.verify(d, sha, True, key))
    if root.exists():
        raise AssertionError("created package before validation")
    print("PASS", count, "negative checks")


with tempfile.TemporaryDirectory() as temp:
    try:
        fixture(Path(temp))
    finally:
        subprocess.run(["gpgconf", "--kill", "gpg-agent"], check=False)
