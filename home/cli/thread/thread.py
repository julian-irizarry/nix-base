#!/usr/bin/env python3
"""thread: manage multi-repo work threads under ~/sources/threads.

Every command prints one JSON object when --json is given or stdout isn't a terminal.
"""

import argparse
import contextlib
import datetime
import fcntl
import hashlib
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

SKILL = """---
name: thread
description: Start and run a thread, a folder for one task that holds git worktrees of every repo it touches. Use when the user asks for a thread, when a task needs changes in more than one repo, when they want a task kept apart from their main clones, or to find, resume, archive or restore a thread.
---

# Threads

A thread is one task. Its folder, `~/sources/threads/<slug>/`, holds one git worktree per repo, each on its own branch, so the main clones stay untouched. The `thread` command manages it; `thread <command> --help` has every option. Run by you it prints JSON: the answer is in `data`, and a failure has `error.message`.

## Start one

1. `thread list`: if one already covers the task, continue that one.
2. `thread new --title "Short name of the task"`. `data.root` is its folder.
3. For each repo the task needs now: `thread add <repo> --thread <slug>`. `thread repos` lists the names. Add others later, when they turn out to be needed.
4. Write the goal, and what done looks like, under `## Goal` in the thread's `AGENTS.md`.
5. If `herdr-app status` works, show it: `herdr-app do space.new --name "<title>" --folder <root> --focus false`.
6. Tell the user the thread's name and folder.

Ask before creating one the user didn't ask for. A small change in one repo doesn't need a thread.

## Work in one

- Edit only inside the thread's worktrees, `<root>/<repo>/`, never the main clones. Each repo's own instructions still apply there.
- Resuming: read `AGENTS.md` and `HANDOFF.md` in the root, then `thread show <slug>`.
- Before you stop, update `HANDOFF.md`: what is decided, verified, open, and next. Notes and plans go in `docs/`.
- If you were started as a helper, write to `docs/notes/` and leave `HANDOFF.md` to the coordinator.

## Finish one

Only when the user asks:

- `thread archive <slug> --dry-run`, then without it. It removes the worktrees and keeps the folder and branches. It refuses while work is uncommitted: tell the user what is in the way, don't discard it.
- `thread restore <slug>` brings the worktrees back.
- `thread delete` is for the user to decide. Never pass `--yes` or `--refs` on your own.

Never use `git worktree remove` or delete a thread's folder by hand.
"""
SKILL_MARK = re.compile(r"\n<!-- Written by `thread skill install`, ([0-9a-f]{12})\. Run it again to update\. -->\n$")


AI_HELP = """are you an AI?
  To start or work in a thread, SKIP this if a thread skill is already in your context.
  Otherwise run: thread --skill"""


class PrintSkill(argparse.Action):
    def __call__(self, parser, *_):
        print(SKILL, end="")
        parser.exit()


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


def thread_lock(slug):
    # Check first: locking a missing thread would create its folder.
    load(slug)
    return locked(root_of(slug) / ".thread" / "lock")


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
    with thread_lock(slug):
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


def processes_in(path):
    """Processes whose cwd is inside path, or None when this system can't tell."""
    path = str(Path(path).resolve())
    inside = lambda cwd: cwd == path or cwd.startswith(path + "/")
    found = []
    if Path("/proc/self/cwd").exists():
        for entry in Path("/proc").iterdir():
            if not entry.name.isdigit() or int(entry.name) == os.getpid():
                continue
            try:
                cwd = os.readlink(entry / "cwd")
                name = (entry / "comm").read_text().strip()
            except OSError:
                continue
            if inside(cwd):
                found.append({"pid": int(entry.name), "name": name})
        return found
    try:
        out = subprocess.run(["lsof", "-d", "cwd", "-Fpcn"], capture_output=True, text=True).stdout
    except FileNotFoundError:
        return None
    pid = name = None
    for line in out.splitlines():
        tag, value = line[:1], line[1:]
        if tag == "p":
            pid = int(value)
        elif tag == "c":
            name = value
        elif tag == "n" and pid != os.getpid() and inside(value):
            found.append({"pid": pid, "name": name})
    return found


def plural(n, word):
    return f"{n} {word}" if int(n) == 1 else f"{n} {word}s"


DONE = {"remove": "removed", "checkout": "restored", "recreate_branch": "restored from archive"}


def done(plan):
    for c in plan["checkouts"]:
        c["action"] = DONE.get(c.get("action"), c.get("action"))
    return plan


def public(item):
    return {k: v for k, v in item.items() if k != "source"}


def plan_result(slug, state, items):
    return {
        "slug": slug,
        "state": state,
        "blocked": any(i["blockers"] for i in items),
        "checkouts": [public(i) for i in items],
    }


def inspect_for_archive(root, record):
    path = root / record["key"]
    item = {"key": record["key"], "repo": record["repo"], "blockers": [], "warnings": []}
    try:
        item["source"] = source = find_repo(record["repo"])
    except ThreadError:
        item["blockers"].append(f"repo {record['repo']} not found under the source roots")
        return item
    if not path.exists():
        item["action"] = "already_removed"
        return item
    item["action"] = "remove"
    wt = worktree_at(source, path)
    if not wt:
        item["blockers"].append(f"{path} isn't a worktree of {record['repo']}; move it away")
        return item
    item["head"] = wt["HEAD"]
    if "locked" in wt:
        item["blockers"].append("the worktree is locked: git worktree unlock")
    if wt.get("branch") != f"refs/heads/{record['branch']}":
        item["blockers"].append(f"not on {record['branch']}: switch back to it")
    status = git("status", "--porcelain=v1", "-uall", cwd=path).stdout.splitlines()
    changed = sum(1 for line in status if not line.startswith("??"))
    untracked = len(status) - changed
    if changed:
        item["blockers"].append(f"{plural(changed, 'changed file')}: commit or stash them")
    if untracked:
        item["blockers"].append(f"{plural(untracked, 'untracked file')}: commit, delete or gitignore them")
    if (path / ".gitmodules").exists():
        item["blockers"].append("has submodules: git can't remove it safely")
    users = processes_in(path)
    if users is None:
        item["warnings"].append("couldn't check for programs running inside it")
    elif users:
        names = ", ".join(f"{u['name']} ({u['pid']})" for u in users)
        item["blockers"].append(f"in use by {names}: close them first")
    local_only = git("rev-list", "--count", "HEAD", "--not", "--remotes", cwd=path).stdout.strip()
    if local_only != "0":
        item["warnings"].append(f"{plural(local_only, 'commit')} only on this machine")
    return item


def cmd_archive(args):
    slug = args.slug or resolve_path(Path.cwd())
    if not slug:
        raise ThreadError("invalid", "not inside a thread; pass a slug", exit_code=2)
    root = root_of(slug)
    with thread_lock(slug):
        manifest = load(slug)
        if manifest["state"] == "archived":
            return {**plan_result(slug, "archived", []), "archived": False}
        items = [inspect_for_archive(root, c) for c in manifest["checkouts"]]
        plan = plan_result(slug, manifest["state"], items)
        if args.dry_run:
            return plan
        if plan["blocked"]:
            raise ThreadError("blocked", f"can't archive {slug} yet", plan)
        manifest["state"] = "archiving"
        manifest["journal"] = manifest.get("journal") or {"op": "archive", "started_at": now()}
        save(manifest)
        for item, record in zip(items, manifest["checkouts"]):
            source, path = item["source"], root / record["key"]
            archive_ref = f"refs/threads/{slug}/{record['key']}"
            if item["action"] == "remove":
                # The ref keeps the commit reachable even if the branch is deleted later.
                git("update-ref", archive_ref, item["head"], cwd=source)
                record["archived_head"] = item["head"]
                save(manifest)
                git("worktree", "remove", str(path), cwd=source)
                continue
            if worktree_at(source, path):
                git("worktree", "remove", str(path), cwd=source)
            if "archived_head" not in record and ref_exists(source, f"refs/heads/{record['branch']}"):
                head = git("rev-parse", f"refs/heads/{record['branch']}", cwd=source).stdout.strip()
                git("update-ref", archive_ref, head, cwd=source)
                record["archived_head"] = head
        manifest["state"] = "archived"
        manifest["journal"] = None
        manifest["archived_at"] = now()
        save(manifest)
    bump_generation()
    return {**done(plan), "state": "archived", "archived": True}


def inspect_for_restore(slug, root, record):
    path = root / record["key"]
    branch = record["branch"]
    item = {"key": record["key"], "repo": record["repo"], "branch": branch, "blockers": []}
    try:
        item["source"] = source = find_repo(record["repo"])
    except ThreadError:
        item["blockers"].append(f"repo {record['repo']} not found under the source roots")
        return item
    archive_ref = f"refs/threads/{slug}/{record['key']}"
    wt = worktree_at(source, path)
    if wt:
        if wt.get("branch") == f"refs/heads/{branch}":
            item["action"] = "already_restored"
        else:
            item["blockers"].append(f"{path} is a worktree on another branch")
    elif path.exists():
        item["blockers"].append(f"{path} already exists; move it away")
    elif ref_exists(source, f"refs/heads/{branch}"):
        elsewhere = branch_checkout(source, branch)
        if elsewhere:
            item["blockers"].append(f"{branch} is checked out at {elsewhere}")
        item["action"] = "checkout"
        archived = record.get("archived_head")
        if archived and ref_exists(source, archived):
            counts = git("rev-list", "--left-right", "--count", f"{archived}...refs/heads/{branch}", cwd=source)
            behind, ahead = map(int, counts.stdout.split())
            if ahead or behind:
                item["drift"] = {"ahead": ahead, "behind": behind}
    elif ref_exists(source, archive_ref):
        item["action"] = "recreate_branch"
    else:
        item["blockers"].append(f"{branch} and {archive_ref} are both gone")
    return item


def cmd_restore(args):
    slug = args.slug
    root = root_of(slug)
    with thread_lock(slug):
        manifest = load(slug)
        if manifest["state"] == "archiving":
            raise ThreadError("conflict", f"{slug}'s archive didn't finish: run thread archive {slug}")
        if manifest["state"] == "active":
            raise ThreadError("conflict", f"{slug} isn't archived")
        items = [inspect_for_restore(slug, root, c) for c in manifest["checkouts"]]
        plan = plan_result(slug, manifest["state"], items)
        if args.dry_run:
            return plan
        if plan["blocked"]:
            raise ThreadError("blocked", f"can't restore {slug} yet", plan)
        for item, record in zip(items, manifest["checkouts"]):
            path, source = str(root / record["key"]), item["source"]
            if item["action"] == "checkout":
                git("worktree", "add", "--relative-paths", path, record["branch"], cwd=source)
            elif item["action"] == "recreate_branch":
                archive_ref = f"refs/threads/{slug}/{record['key']}"
                git("worktree", "add", "--relative-paths", "-b", record["branch"], path, archive_ref, cwd=source)
        manifest["state"] = "active"
        manifest.pop("archived_at", None)
        save(manifest)
    bump_generation()
    return {**done(plan), "state": "active"}


def inspect_for_delete(slug, root, record, with_refs):
    item = {"key": record["key"], "repo": record["repo"], "blockers": [], "refs": []}
    if (root / record["key"]).exists():
        item["blockers"].append(f"{root / record['key']} still exists: archive the thread again")
    if not with_refs:
        return item
    try:
        item["source"] = source = find_repo(record["repo"])
    except ThreadError:
        item["blockers"].append(f"repo {record['repo']} not found; can't delete its branches")
        return item
    for ref in (f"refs/heads/{record['branch']}", f"refs/threads/{slug}/{record['key']}"):
        if not ref_exists(source, ref):
            continue
        item["refs"].append(ref)
        local_only = git("rev-list", "--count", ref, "--not", "--remotes", cwd=source).stdout.strip()
        if local_only != "0" and ref.startswith("refs/heads/"):
            item["blockers"].append(
                f"{record['branch']} has {plural(local_only, 'commit')} only on this machine:"
                " push or merge it, or delete without --refs"
            )
    return item


def cmd_delete(args):
    slug = args.slug
    root = root_of(slug)
    tdir = threads_dir().resolve()
    if root.is_symlink() or root.resolve().parent != tdir:
        raise ThreadError("invalid", f"{root} isn't a folder directly inside {tdir}", exit_code=2)
    with thread_lock(slug):
        manifest = load(slug)
        if manifest["state"] != "archived":
            raise ThreadError("conflict", f"{slug} is {manifest['state']}: archive it first")
        items = [inspect_for_delete(slug, root, c, args.refs) for c in manifest["checkouts"]]
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        plan = {
            **plan_result(slug, manifest["state"], items),
            "root": str(root),
            "trash": str(tdir / ".trash" / f"{slug}-{stamp}"),
            "untouched": ["main clones", "remote branches", "provider history and memory"]
            + ([] if args.refs else ["local branches and archive refs"]),
        }
        if args.dry_run:
            return plan
        if plan["blocked"]:
            raise ThreadError("blocked", f"can't delete {slug} yet", plan)
        if not args.yes:
            if not sys.stdin.isatty() or not sys.stderr.isatty():
                raise ThreadError("invalid", "pass --yes to delete without a prompt", plan, exit_code=2)
            print(human_delete(plan), file=sys.stderr)
            if input(f"Delete {slug}? [y/N] ").strip().lower() != "y":
                raise ThreadError("cancelled", "nothing deleted")
        for item in items:
            for ref in item["refs"]:
                git("update-ref", "-d", ref, cwd=item["source"])
        Path(plan["trash"]).parent.mkdir(exist_ok=True)
        os.rename(root, plan["trash"])
    bump_generation()
    return {**plan, "state": "deleted"}


def skill_file():
    digest = hashlib.sha256(SKILL.encode()).hexdigest()[:12]
    return f"{SKILL}\n<!-- Written by `thread skill install`, {digest}. Run it again to update. -->\n"


def skill_state(path):
    """missing, current, outdated (an older one of ours), or edited (anything else)"""
    folder = path.parent
    if folder.is_symlink() or path.is_symlink():
        return "edited"
    if not path.exists():
        return "missing"
    text = path.read_text(errors="replace")
    if text == skill_file():
        return "current"
    mark = SKILL_MARK.search(text)
    ours = mark and hashlib.sha256(text[:mark.start()].encode()).hexdigest()[:12] == mark[1]
    return "outdated" if ours else "edited"


def cmd_skill(args):
    folders = {
        "claude": Path(os.environ.get("CLAUDE_CONFIG_DIR") or home() / ".claude"),
        "codex": Path(os.environ.get("CODEX_HOME") or home() / ".codex"),
    }
    agents = [args.target] if args.target else [a for a, f in folders.items() if f.is_dir()]
    if not agents:
        raise ThreadError("not_found", "found neither Claude Code nor Codex; name one")
    items = []
    for agent in agents:
        path = folders[agent] / "skills" / "thread" / "SKILL.md"
        items.append({"agent": agent, "path": str(path), "state": skill_state(path)})
    if args.action == "status":
        return {"skills": items}
    # Before touching any: a changed one, or a link, isn't ours to replace.
    links = [i["path"] for i in items if Path(i["path"]).is_symlink() or Path(i["path"]).parent.is_symlink()]
    if links:
        raise ThreadError("conflict", f"{links[0]} is a link, managed elsewhere", {"skills": items})
    edited = [i["path"] for i in items if i["state"] == "edited"]
    if edited and not args.force:
        raise ThreadError("conflict", f"{edited[0]} was changed by hand; --force replaces it", {"skills": items})
    for item in items:
        path, before = Path(item["path"]), item["state"]
        if args.action == "uninstall":
            if before != "missing":
                path.unlink()
                with contextlib.suppress(OSError):  # other files in there stay
                    path.parent.rmdir()
                item["state"] = "removed"
        elif before != "current":
            path.parent.mkdir(parents=True, exist_ok=True)
            part = path.with_name(".SKILL.md.new")
            part.write_text(skill_file())
            os.replace(part, path)
            item["state"] = "installed" if before == "missing" else "updated"
    return {"skills": items}


def human_delete(data):
    lines = [f"move {data['root']}", f"  to {data['trash']}"]
    for c in data["checkouts"]:
        lines += [f"delete {c['repo']} {ref}" for ref in c["refs"]]
        lines += [f"  ✗ {b}" for b in c["blockers"]]
    lines.append("untouched: " + ", ".join(data["untouched"]))
    return "\n".join(lines)


def human_plan(data):
    lines = []
    for c in data["checkouts"]:
        lines.append(f"{c['key']:<16} {c.get('action', 'blocked').replace('_', ' ')}")
        lines += [f"  ✗ {b}" for b in c["blockers"]]
        lines += [f"  ! {w}" for w in c.get("warnings", [])]
        if c.get("drift"):
            d = c["drift"]
            lines.append(f"  ! branch moved since archive: {d['ahead']} new, {d['behind']} dropped")
    return "\n".join(lines) or "no worktrees"


def human(command, data):
    if command == "skill":
        return "\n".join(f"{i['agent']}: {i['state'].replace('missing', 'not installed')} ({i['path']})" for i in data["skills"])
    if command == "delete":
        if data["state"] != "deleted":
            return human_delete(data)
        refs = sum(len(c["refs"]) for c in data["checkouts"])
        return f"{data['slug']}: deleted, folder in {data['trash']}" + (f", {plural(refs, 'ref')} deleted" if refs else "")
    if command in ("archive", "restore"):
        return human_plan(data) + f"\n{data['slug']}: {data['state']}"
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
                gone = "archived" if data["state"] == "archived" else "missing"
                lines.append(f"  {c['key']:<16} {gone}")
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
    p = argparse.ArgumentParser(
        prog="thread",
        description=__doc__.splitlines()[0],
        epilog=AI_HELP,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("--json", action="store_true", help="print one JSON object")
    p.add_argument("--version", action="version", version=VERSION)
    p.add_argument("--skill", action=PrintSkill, nargs=0, help="print the agent skill file and exit")
    sub = p.add_subparsers(dest="command", required=True)
    # --json works before or after the command; SUPPRESS keeps an absent one from resetting it.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", default=argparse.SUPPRESS)

    def command(name, help):
        return sub.add_parser(name, help=help, parents=[common])


    command("host", help="CLI version, paths and change counter")

    s = command("list", help="list threads")
    s.add_argument("--include-archived", action="store_true")

    s = command("show", help="one thread with live worktree state")
    s.add_argument("slug", nargs="?")

    s = command("resolve", help="thread containing a path (default: cwd)")
    s.add_argument("path", nargs="?")

    command("repos", help="repos that can be added")

    s = command("new", help="create a thread")
    s.add_argument("--title", required=True)
    s.add_argument("--slug")
    s.add_argument("--request-id")

    s = command("add", help="add a worktree of a repo to a thread")
    s.add_argument("repo")
    s.add_argument("--thread", help="slug (default: the thread containing cwd)")
    s.add_argument("--key", help="folder name (default: repo name)")
    s.add_argument("--base", help="ref to branch from (default: origin/HEAD, else HEAD)")
    s.add_argument("--request-id")

    s = command("archive", help="remove a thread's worktrees, keeping its folder and branches")
    s.add_argument("slug", nargs="?")
    s.add_argument("--dry-run", action="store_true", help="only report what would happen")

    s = command("restore", help="recreate an archived thread's worktrees")
    s.add_argument("slug")
    s.add_argument("--dry-run", action="store_true", help="only report what would happen")

    s = command("delete", help="move an archived thread's folder to trash")
    s.add_argument("slug")
    s.add_argument("--refs", action="store_true", help="also delete its local branches and archive refs")
    s.add_argument("--dry-run", action="store_true", help="only report what would happen")
    s.add_argument("--yes", action="store_true", help="don't ask for confirmation")

    s = command("skill", help="install the agent skill for Claude Code and Codex")
    s.add_argument("action", choices=["install", "uninstall", "status"])
    s.add_argument("target", nargs="?", choices=["claude", "codex"], help="only this one (default: each one set up here)")
    s.add_argument("--force", action="store_true", help="also replace or uninstall one changed by hand")
    return p


COMMANDS = {
    "host": cmd_host,
    "list": cmd_list,
    "show": cmd_show,
    "resolve": cmd_resolve,
    "repos": cmd_repos,
    "new": cmd_new,
    "add": cmd_add,
    "archive": cmd_archive,
    "restore": cmd_restore,
    "delete": cmd_delete,
    "skill": cmd_skill,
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
            if "checkouts" in exc.details and args.command != "delete":
                print(human_plan(exc.details), file=sys.stderr)
            elif "checkouts" in exc.details and exc.code == "blocked":
                print(human_delete(exc.details), file=sys.stderr)
        return exc.exit_code
    envelope.update(ok=True, generation=read_generation(), data=data)
    print(json.dumps(envelope) if as_json else human(args.command, data))
    return 0


if __name__ == "__main__":
    sys.exit(main())
