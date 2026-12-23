"""Strict runtime backend.env transition and repeatable Prisma migration prefix validator."""
import hashlib
from pathlib import Path
import re
import sys

TEMPLATE_FLAGS = (
    "TEMPLATE_MANAGEMENT_ENABLED",
    "TEMPLATE_SUBMISSION_ENABLED",
    "TEMPLATE_STATUS_SYNC_ENABLED",
    "TEMPLATE_STATUS_WEBHOOK_ENABLED",
)
VALID_LINE = re.compile(r"^([A-Z][A-Z0-9_]*)=(.*)$")
SUSPICIOUS_DIRECTIVE = re.compile(r"^\s*(?:export\s+)?(WA_GRAPH_VERSION|TEMPLATE_[A-Z0-9_]+)\s*=")
ALLOWED_OLD_VERSIONS = (None, "v23.0", "v26.0")
REQUIRED_NEW_VERSION = "v26.0"


def parse_env(text, strict_duplicates=True):
    values = {}
    for idx, raw in enumerate(text.splitlines(), 1):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        m = VALID_LINE.match(raw)
        if not m:
            if SUSPICIOUS_DIRECTIVE.match(raw):
                raise ValueError(f"Malformed sensitive directive on line {idx}")
            raise ValueError(f"Malformed environment entry on line {idx}")
        key, val = m.group(1), m.group(2)
        if key in values:
            if strict_duplicates or key == "WA_GRAPH_VERSION" or key.startswith("TEMPLATE_"):
                raise ValueError(f"Duplicate environment key: {key}")
        values[key] = val
    return values


def validate_env_transition(old_text, new_text):
    old_env = parse_env(old_text, strict_duplicates=True)
    new_env = parse_env(new_text, strict_duplicates=True)

    old_ver = old_env.get("WA_GRAPH_VERSION")
    if old_ver not in ALLOWED_OLD_VERSIONS:
        raise ValueError(f"Unexpected previous WA_GRAPH_VERSION: {old_ver}")

    new_ver = new_env.get("WA_GRAPH_VERSION")
    if new_ver != REQUIRED_NEW_VERSION:
        raise ValueError(f"New runtime WA_GRAPH_VERSION must be {REQUIRED_NEW_VERSION} (got {new_ver})")

    if new_env.get("TEMPLATE_PILOT"):
        pass  # Deprecated; ignored if absent

    for flag in TEMPLATE_FLAGS:
        if new_env.get(flag, "false") != "false":
            raise ValueError(f"Expected {flag}=false during initial disabled deployment")

    if new_env.get("STORAGE_DRIVER") != "s3":
        raise ValueError("Expected STORAGE_DRIVER=s3 (Spaces preserved)")
    if new_env.get("NODE_ENV", "production") != "production":
        raise ValueError("Expected NODE_ENV=production")

    ignored = set(TEMPLATE_FLAGS) | {"WA_GRAPH_VERSION"}
    old_other = {k: v for k, v in old_env.items() if k not in ignored}
    new_other = {k: v for k, v in new_env.items() if k not in ignored}
    if old_other != new_other:
        added = sorted(set(new_other) - set(old_other))
        removed = sorted(set(old_other) - set(new_other))
        changed = sorted(k for k in set(old_other) & set(new_other) if old_other[k] != new_other[k])
        raise ValueError(
            f"Unauthorized backend.env changes detected (added={added}, removed={removed}, changed={changed})"
        )


def validate_migration_prefix(applied_rows, package_migrations):
    """
    applied_rows: list of (migration_name, checksum, ok_flag) from _prisma_migrations ORDER BY migration_name
    package_migrations: sorted list of (migration_name, sha256_hex) from package/migrations/20*/migration.sql
    """
    if len(package_migrations) < 8:
        raise ValueError(f"Expected at least 8 migrations in package (found {len(package_migrations)})")
    if len(applied_rows) < 5:
        raise ValueError(f"Expected at least 5 historical migrations applied in DB (found {len(applied_rows)})")
    if len(applied_rows) > len(package_migrations):
        raise ValueError("Database has more migrations than release package; refusing to deploy older schema")
    for idx, row in enumerate(applied_rows):
        if len(row) != 3:
            raise ValueError(f"Malformed _prisma_migrations row at index {idx}")
        name, checksum, ok = row
        if ok != "t":
            raise ValueError(f"Incomplete or rolled-back migration in DB: {name}")
        pkg_name, pkg_sha = package_migrations[idx]
        if name != pkg_name or checksum != pkg_sha:
            raise ValueError(f"Migration mismatch at position {idx}: db={name} package={pkg_name}")


def main(argv):
    if len(argv) == 4 and argv[1] == "--env":
        old_text = Path(argv[2]).read_text(encoding="utf-8")
        new_text = Path(argv[3]).read_text(encoding="utf-8")
        validate_env_transition(old_text, new_text)
        print("PASS runtime backend.env transition validated (WA_GRAPH_VERSION=v26.0, template flags disabled)")
        return 0
    if len(argv) == 3 and argv[1] == "--migrations":
        mig_root = Path(argv[2])
        sql_files = sorted(mig_root.glob("20*/migration.sql"))
        pkg = [
            (p.parent.name, hashlib.sha256(p.read_bytes()).hexdigest())
            for p in sql_files
        ]
        applied = [
            tuple(line.split("|"))
            for line in sys.stdin.read().splitlines()
            if line.strip()
        ]
        validate_migration_prefix(applied, pkg)
        print(f"PASS migration prefix validated ({len(applied)} applied -> {len(pkg)} packaged)")
        return 0
    raise SystemExit("Usage: validate_runtime_env.py --env <old> <new> | --migrations <migrations_dir>")


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
