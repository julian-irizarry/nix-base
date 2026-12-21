#!/usr/bin/env python3
"""thread: manage multi-repo work threads under ~/sources/threads.

Every command prints one JSON object when --json is given or stdout isn't a terminal.
"""

import argparse
import contextlib
import datetime
import fcntl
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
from pathlib import Path

VERSION = "0.1.0"
SCHEMA = 1
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
LOCK_TIMEOUT = 5.0

AGENTS_TEMPLATE = """# {title}

## Goal

(What done looks like.)

## Layout

- This folder is the thread root. The coordinator works here.
- Each subfolder with a `.git` file is a worktree on branch `threads/{slug}/<folder>`.
- `HANDOFF.md` is the restart point. Only the coordinator edits it.
- Plans, decisions, reviews and notes go under `docs/`. Helpers write to `docs/notes/`.
- Add worktrees with `thread add <repo>`. Don't use `herdr worktree remove` or `git worktree remove` here.
"""

HANDOFF_TEMPLATE = """# Handoff: {title}

**Goal**:
**Decided**:
**Verified**:
**Open**:
**Next**:
"""


class ThreadError(Exception):
    def __init__(self, code, message, details=None, exit_code=1):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}
        self.exit_code = exit_code


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def home():
    return Path(os.environ.get("HOME", str(Path.home())))


def threads_dir():
    return Path(os.environ.get("THREAD_DIR", home() / "sources" / "threads"))


def source_roots():
    raw = os.environ.get("THREAD_SOURCE_ROOTS")
    roots = raw.split(":") if raw else [str(home() / "sources")]
    return [Path(r) for r in roots if r]


def state_dir():
    xdg = os.environ.get("XDG_STATE_HOME", str(home() / ".local" / "state"))
    return Path(os.environ.get("THREAD_STATE_DIR", Path(xdg) / "thread"))


def git(*args, cwd=None, check=True):
    proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if check and proc.returncode != 0:
        raise ThreadError(
            "git_failed",
            f"git {' '.join(args)} failed",
            {"stderr": proc.stderr.strip(), "cwd": str(cwd) if cwd else None},
        )
    return proc


@contextlib.contextmanager
def locked(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a+") as fh:
        deadline = time.monotonic() + LOCK_TIMEOUT
        while True:
            try:
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > deadline:
                    raise ThreadError("busy", f"{path} is locked", exit_code=75)
                time.sleep(0.05)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def read_generation():
    try:
        return int((state_dir() / "generation").read_text().strip() or 0)
    except FileNotFoundError:
        return 0


def bump_generation():
    with locked(state_dir() / "generation.lock"):
        gen = read_generation() + 1
        write_atomic(state_dir() / "generation", f"{gen}\n")
    return gen


def write_atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text)
    os.replace(tmp, path)


def slugify(title):
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:48].strip("-")
    if not slug:
        raise ThreadError("invalid", f"can't make a slug from {title!r}; pass --slug", exit_code=2)
    return slug


def check_name(kind, value):
    if not NAME_RE.match(value):
        raise ThreadError(
            "invalid",
            f"{kind} {value!r} must be lowercase letters, digits and dashes",
            exit_code=2,
        )


def root_of(slug):
    return threads_dir() / slug


def manifest_path(root):
    return root / ".thread" / "thread.json"


def load(slug):
    check_name("slug", slug)
    path = manifest_path(root_of(slug))
    if not path.is_file():
        raise ThreadError("not_found", f"no thread {slug!r} in {threads_dir()}")
    return json.loads(path.read_text())


def save(manifest):
    manifest["updated_at"] = now()
    write_atomic(manifest_path(root_of(manifest["slug"])), json.dumps(manifest, indent=2) + "\n")


def resolve_path(path):
    path = Path(path).resolve()
    base = threads_dir().resolve()
    for candidate in (path, *path.parents):
        if candidate.parent == base and manifest_path(candidate).is_file():
            return candidate.name
        if candidate == base:
            break
    return None


def thread_from(args):
    slug = args.thread or resolve_path(Path.cwd())
    if not slug:
        raise ThreadError("invalid", "not inside a thread; pass --thread", exit_code=2)
    return slug


def is_main_clone(path):
    return (path / ".git").is_dir()


def list_repos():
    tdir = threads_dir().resolve()
    seen = {}
    for root in source_roots():
        if not root.is_dir():
            continue
        for child in sorted(root.iterdir()):
            if child.name.startswith(".") or child.resolve() == tdir:
                continue
            if child.is_dir() and is_main_clone(child) and child.name not in seen:
                seen[child.name] = child
    return seen


def find_repo(name):
    repos = list_repos()
    if name not in repos:
        raise ThreadError(
            "invalid",
            f"no repo {name!r} under {':'.join(map(str, source_roots()))}",
            {"available": sorted(repos)},
            exit_code=2,
        )
    return repos[name]


def default_base(source):
    proc = git("symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD", cwd=source, check=False)
    if proc.returncode == 0 and proc.stdout.strip():
        return proc.stdout.strip()
    return git("rev-parse", "--abbrev-ref", "HEAD", cwd=source).stdout.strip()


def ref_exists(source, ref):
    return git("rev-parse", "-q", "--verify", f"{ref}^{{commit}}", cwd=source, check=False).returncode == 0


def is_ancestor(source, ancestor, descendant):
    return git("merge-base", "--is-ancestor", ancestor, descendant, cwd=source, check=False).returncode == 0


def worktrees(source):
    out = git("worktree", "list", "--porcelain", cwd=source).stdout
    result, current = [], {}
    for line in out.splitlines() + [""]:
        if not line:
            if current:
                result.append(current)
            current = {}
            continue
        key, _, value = line.partition(" ")
        current[key] = value or True
    return result


def worktree_at(source, path):
    path = Path(path).resolve()
    for wt in worktrees(source):
        if Path(wt["worktree"]).resolve() == path:
            return wt
    return None


def branch_checkout(source, branch):
    for wt in worktrees(source):
        if wt.get("branch") == f"refs/heads/{branch}":
            return wt["worktree"]
    return None


def checkout_state(root, checkout):
    path = root / checkout["key"]
    state = {**checkout, "path": str(path), "exists": path.is_dir()}
    if not state["exists"]:
        return state
    status = git("status", "--porcelain=v2", "--branch", cwd=path, check=False)
    if status.returncode != 0:
        state["error"] = status.stderr.strip()
        return state
    dirty = untracked = 0
    for line in status.stdout.splitlines():
        if line.startswith("# branch.head "):
            state["current_branch"] = line.split(" ", 2)[2]
        elif line.startswith("# branch.oid "):
            state["head"] = line.split(" ", 2)[2]
        elif line.startswith("# branch.upstream "):
            state["upstream"] = line.split(" ", 2)[2]
        elif line.startswith("# branch.ab "):
            ahead, behind = line.split(" ")[2:4]
            state["ahead"], state["behind"] = int(ahead), -int(behind)
        elif line.startswith("?"):
            untracked += 1
        elif line[:1] in "12u":
            dirty += 1
    state["dirty"], state["untracked"] = dirty, untracked
    return state


def cmd_host(args):
    return {
        "cli_version": VERSION,
        "threads_dir": str(threads_dir()),
        "source_roots": [str(r) for r in source_roots()],
        "generation": read_generation(),
    }


def summary(manifest):
    root = root_of(manifest["slug"])
    handoff = root / "HANDOFF.md"
    return {
        "slug": manifest["slug"],
        "title": manifest["title"],
        "state": manifest["state"],
        "created_at": manifest["created_at"],
        "updated_at": manifest["updated_at"],
        "root": str(root),
        "checkouts": [c["key"] for c in manifest["checkouts"]],
        "handoff_mtime": handoff.stat().st_mtime if handoff.exists() else None,
        "journal": manifest.get("journal"),
    }


def cmd_list(args):
    tdir = threads_dir()
    if not tdir.is_dir():
        return []
    rows = []
    for child in sorted(tdir.iterdir()):
        path = manifest_path(child)
        if child.name.startswith(".") or not path.is_file():
            continue
        try:
            manifest = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            rows.append({"slug": child.name, "state": "unreadable", "error": str(exc)})
            continue
        if manifest["state"] == "archived" and not args.include_archived:
            continue
        rows.append(summary(manifest))
    rows.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return rows


def cmd_show(args):
    slug = args.slug or resolve_path(Path.cwd())
    if not slug:
        raise ThreadError("invalid", "not inside a thread; pass a slug", exit_code=2)
    manifest = load(slug)
    root = root_of(slug)
    data = summary(manifest)
    data["id"] = manifest["id"]
    data["checkouts"] = [checkout_state(root, c) for c in manifest["checkouts"]]
    data["docs"] = sorted(
        str(p.relative_to(root)) for p in (root / "docs").rglob("*") if p.is_file()
    ) if (root / "docs").is_dir() else []
    return data


def cmd_resolve(args):
    slug = resolve_path(args.path or Path.cwd())
    if not slug:
        raise ThreadError("not_found", f"{args.path or Path.cwd()} is not inside a thread")
    return {"slug": slug, "root": str(root_of(slug))}


def cmd_repos(args):
    return [{"name": name, "path": str(path)} for name, path in list_repos().items()]


def cmd_new(args):
    slug = args.slug or slugify(args.title)
    check_name("slug", slug)
    root = root_of(slug)
    with locked(threads_dir() / ".lock"):
        if root.exists():
            path = manifest_path(root)
            existing = json.loads(path.read_text()) if path.is_file() else None
            if existing and args.request_id and existing.get("request_id") == args.request_id:
                return {"slug": slug, "root": str(root), "created": False, "matched_request": True}
            raise ThreadError(
                "conflict",
                f"{root} already exists",
                {"slug": slug, "root": str(root), "is_thread": existing is not None},
            )
        (root / ".thread").mkdir(parents=True)
        (root / "docs").mkdir()
        (root / "AGENTS.md").write_text(AGENTS_TEMPLATE.format(title=args.title, slug=slug))
        (root / "CLAUDE.md").write_text("@AGENTS.md\n")
        (root / "HANDOFF.md").write_text(HANDOFF_TEMPLATE.format(title=args.title))
        stamp = now()
        save({
            "v": SCHEMA,
            "id": f"th_{secrets.token_hex(6)}",
            "slug": slug,
            "title": args.title,
            "state": "active",
            "created_at": stamp,
            "updated_at": stamp,
            "request_id": args.request_id,
            "checkouts": [],
            "journal": None,
        })
    bump_generation()
    return {"slug": slug, "root": str(root), "created": True, "matched_request": False}


def cmd_add(args):
    slug = thread_from(args)
    source = find_repo(args.repo)
    key = args.key or args.repo
    check_name("key", key)
    root = root_of(slug)
    branch = f"threads/{slug}/{key}"
    path = root / key
    with locked(root / ".thread" / "lock"):
        manifest = load(slug)
        if manifest["state"] != "active":
            raise ThreadError("conflict", f"thread {slug!r} is {manifest['state']}")
        record = next((c for c in manifest["checkouts"] if c["key"] == key), None)
        if record and record["repo"] != args.repo:
            raise ThreadError(
                "conflict", f"{key!r} is already a worktree of {record['repo']}", {"key": key}
            )
        existing = worktree_at(source, path)
        if record and existing:
            return {"key": key, "repo": args.repo, "path": str(path), "branch": branch, "created": False}
        if existing:
            # A crash after git created it but before the manifest was written.
            if existing.get("branch") != f"refs/heads/{branch}":
                raise ThreadError("conflict", f"{path} is on another branch", {"worktree": existing})
            base = args.base or default_base(source)
        else:
            if path.exists():
                raise ThreadError("conflict", f"{path} exists and isn't a worktree of {args.repo}")
            base = args.base or default_base(source)
            if not ref_exists(source, base):
                raise ThreadError("invalid", f"base {base!r} doesn't exist in {args.repo}", exit_code=2)
            remotes = git(
                "for-each-ref", "--format=%(refname)", f"refs/remotes/*/{branch}", cwd=source
            ).stdout.split()
            for remote in remotes:
                if not is_ancestor(source, remote, base):
                    raise ThreadError(
                        "conflict",
                        f"{remote} already exists, maybe from another machine; pick another --key",
                        {"remote_ref": remote},
                    )
            if ref_exists(source, f"refs/heads/{branch}"):
                elsewhere = branch_checkout(source, branch)
                if elsewhere:
                    raise ThreadError("conflict", f"{branch} is checked out at {elsewhere}")
                git("worktree", "add", "--relative-paths", str(path), branch, cwd=source)
            else:
                git("worktree", "add", "--relative-paths", "-b", branch, str(path), base, cwd=source)
        if not record:
            manifest["checkouts"].append({
                "key": key,
                "repo": args.repo,
                "branch": branch,
                "base": base,
                "added_at": now(),
                "request_id": args.request_id,
            })
            save(manifest)
    bump_generation()
    return {"key": key, "repo": args.repo, "path": str(path), "branch": branch, "created": True}


def human(command, data):
    if command == "list":
        if not data:
            return "no threads"
        width = max(len(r["slug"]) for r in data)
        return "\n".join(
            f"{r['slug']:<{width}}  {r.get('state', ''):<8}  {', '.join(r.get('checkouts', []))}"
            for r in data
        )
    if command == "repos":
        return "\n".join(r["name"] for r in data)
    if command == "show":
        lines = [f"{data['title']} ({data['slug']}, {data['state']})", data["root"]]
        for c in data["checkouts"]:
            if not c["exists"]:
                lines.append(f"  {c['key']:<16} missing")
                continue
            marks = []
            if c.get("dirty"):
                marks.append(f"{c['dirty']} changed")
            if c.get("untracked"):
                marks.append(f"{c['untracked']} untracked")
            if c.get("ahead"):
                marks.append(f"{c['ahead']} ahead")
            lines.append(f"  {c['key']:<16} {c.get('current_branch', '?')}  {', '.join(marks) or 'clean'}")
        return "\n".join(lines)
    if command in ("new", "resolve"):
        return data["root"]
    if command == "add":
        return data["path"]
    return json.dumps(data, indent=2)


def parser():
    p = argparse.ArgumentParser(prog="thread", description=__doc__.splitlines()[0])
    p.add_argument("--json", action="store_true", help="print one JSON object")
    p.add_argument("--version", action="version", version=VERSION)
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("host", help="CLI version, paths and change counter")

    s = sub.add_parser("list", help="list threads")
    s.add_argument("--include-archived", action="store_true")

    s = sub.add_parser("show", help="one thread with live worktree state")
    s.add_argument("slug", nargs="?")

    s = sub.add_parser("resolve", help="thread containing a path (default: cwd)")
    s.add_argument("path", nargs="?")

    sub.add_parser("repos", help="repos that can be added")

    s = sub.add_parser("new", help="create a thread")
    s.add_argument("--title", required=True)
    s.add_argument("--slug")
    s.add_argument("--request-id")

    s = sub.add_parser("add", help="add a worktree of a repo to a thread")
    s.add_argument("repo")
    s.add_argument("--thread", help="slug (default: the thread containing cwd)")
    s.add_argument("--key", help="folder name (default: repo name)")
    s.add_argument("--base", help="ref to branch from (default: origin/HEAD, else HEAD)")
    s.add_argument("--request-id")
    return p


COMMANDS = {
    "host": cmd_host,
    "list": cmd_list,
    "show": cmd_show,
    "resolve": cmd_resolve,
    "repos": cmd_repos,
    "new": cmd_new,
    "add": cmd_add,
}


def main(argv=None):
    args = parser().parse_args(argv)
    as_json = args.json or not sys.stdout.isatty()
    envelope = {"v": SCHEMA, "host": {"hostname": socket.gethostname()}}
    try:
        data = COMMANDS[args.command](args)
    except ThreadError as exc:
        envelope.update(ok=False, generation=read_generation(), error={
            "code": exc.code,
            "message": exc.message,
            "retryable": exc.code == "busy",
            "details": exc.details,
        })
        if as_json:
            print(json.dumps(envelope))
        else:
            print(f"thread: {exc.message}", file=sys.stderr)
            if exc.details.get("stderr"):
                print(exc.details["stderr"], file=sys.stderr)
        return exc.exit_code
    envelope.update(ok=True, generation=read_generation(), data=data)
    print(json.dumps(envelope) if as_json else human(args.command, data))
    return 0


if __name__ == "__main__":
    sys.exit(main())
