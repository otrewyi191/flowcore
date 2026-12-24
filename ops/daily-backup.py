#!/usr/bin/env python3
"""Create or verify/restore a FlowCore database and its referenced attachments."""
import argparse
import hashlib
import os
import re
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path


def attachments(database):
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("SQLite quick check failed")
        for name, size, digest in db.execute("SELECT storage_name,size_bytes,sha256 FROM attachments"):
            if not re.fullmatch(r"[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+", name):
                raise ValueError("Invalid attachment name")
            yield name, size, digest


def verify(path, size, digest):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Missing or incomplete attachment {path.name}")
    hash_value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            hash_value.update(chunk)
    if hash_value.hexdigest() != digest:
        raise ValueError(f"Attachment checksum failed: {path.name}")


def snapshot(data, database, container):
    if container:
        with tempfile.TemporaryDirectory(dir=data, prefix=".backup-") as directory:
            path = Path(directory)
            owner = (data / "flowcore.db").stat()
            os.chown(path, owner.st_uid, owner.st_gid)
            subprocess.run(["podman", "exec", container, "/flowcore", "backup-db",
                            f"/data/{path.name}/flowcore.db"], check=True, timeout=300)
            shutil.copyfile(path / "flowcore.db", database)
        return
    with closing(sqlite3.connect((data / "flowcore.db").as_uri() + "?mode=ro", uri=True)) as live:
        with closing(sqlite3.connect(database)) as copy:
            live.backup(copy)
            copy.execute("PRAGMA journal_mode=DELETE")


def backup(data, output, keep, container):
    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    archive = output / f"flowcore-{stamp}.tar.gz"
    with tempfile.TemporaryDirectory(dir=output) as directory:
        stage = Path(directory)
        database = stage / "flowcore.db"
        snapshot(data, database, container)
        temporary = stage / archive.name
        with tarfile.open(temporary, "w:gz") as bundle:
            bundle.add(database, arcname="flowcore.db")
            (stage / "uploads").mkdir()
            for name, size, digest in attachments(database):
                source = data / "uploads" / name
                file = stage / "uploads" / name
                if source.is_symlink():
                    raise ValueError(f"Invalid attachment {name}")
                shutil.copyfile(source, file)
                verify(file, size, digest)
                bundle.add(file, arcname=f"uploads/{name}")
        temporary.chmod(0o600)
        temporary.rename(archive)
    recent = sorted(p for p in output.iterdir() if re.fullmatch(r"flowcore-\d{8}T\d{12}Z\.tar\.gz", p.name))
    for obsolete in recent[:-keep]:
        obsolete.unlink()
    print(archive)


def restore(archive, destination):
    if destination.exists() or destination.is_symlink():
        raise ValueError("Restore destination must be a new directory")
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        stage = Path(directory) / "verified"
        (stage / "uploads").mkdir(parents=True, mode=0o700)
        with tarfile.open(archive, "r:gz") as bundle:
            for member in bundle:
                if not member.isfile() or not re.fullmatch(
                    r"flowcore\.db|uploads/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+", member.name
                ):
                    raise ValueError(f"Invalid archive member: {member.name}")
                with bundle.extractfile(member) as source, (stage / member.name).open("xb") as result:
                    shutil.copyfileobj(source, result)
        if not (stage / "flowcore.db").is_file():
            raise ValueError("Missing SQLite database")
        for name, size, digest in attachments(stage / "flowcore.db"):
            verify(stage / "uploads" / name, size, digest)
        stage.chmod(0o700)
        stage.rename(destination)
    print(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command")
    create = commands.add_parser("create")
    create.add_argument("data", type=Path)
    create.add_argument("output", type=Path)
    create.add_argument("--keep", type=int, default=14)
    create.add_argument("--container", help="Use a running FlowCore container to create the SQLite snapshot")
    recover = commands.add_parser("restore")
    recover.add_argument("archive", type=Path)
    recover.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.command == "create":
        if args.keep < 1:
            parser.error("--keep must be positive")
        backup(args.data.resolve(), args.output.resolve(), args.keep, args.container)
    elif args.command == "restore":
        restore(args.archive, args.destination.absolute())
    else:
        parser.error("choose create or restore")


if __name__ == "__main__":
    main()
