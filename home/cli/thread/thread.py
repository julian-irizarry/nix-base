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
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

VERSION = "0.1.0"
SCHEMA = 2  # thread.json; saved as 1 while every branch has its automatic name
ANSWER = 1  # the --json answers
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
# What git allows in a branch name, minus a leading dash.
BRANCH_RE = re.compile(
    r"^(?![-/.])(?!.*(?:\.\.|//|/\.|@\{|\.lock(?:/|$)))[^\x00-\x20\x7f~^:?*\[\\]+(?<![/.])\Z"
)
LOCK_TIMEOUT = 5.0
STATES = ("active", "archiving", "archived")
# Set inside git hooks and aliases, they would point every git call here at another repo.
GIT_OVERRIDES = (
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE", "GIT_PREFIX",
)

AGENTS_TEMPLATE = """# {title}

## Goal

(What done looks like.)

## Layout

- This folder is the thread root. The coordinator works here.
- Each subfolder with a `.git` file is a worktree of one repo, on its own branch, named for the work in that repo.
- `HANDOFF.md` is the restart point. Only the coordinator edits it.
- Plans, decisions, reviews and notes go under `docs/`. Helpers write to `docs/notes/`.
- Add worktrees with `thread add <repo> --branch <name>`. Don't use `herdr worktree remove` or `git worktree remove` here.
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

A thread is one task. Its folder, `~/sources/threads/<slug>/`, holds one git worktree per repo, each on its own branch, so the main clones stay untouched. The `thread` command manages it; `thread <command> --help` has every option. Pass `--json`: the answer is in `data`, and a failure has `error.message`.

## Start one

1. `thread list --include-archived`: if one already covers the task, continue that one, and `thread restore` it first if it's archived.
2. `thread new --title "Short name of the task"`. `data.root` is its folder.
3. For each repo the task needs now: `thread add <repo> --thread <slug> --branch <name>`, with a name as under Branches. `thread repos` lists the names. If a repo's name can't be a folder name, add `--key <name>`. Add others later, when they turn out to be needed.
4. Write the goal, and what done looks like, under `## Goal` in the thread's `AGENTS.md`.
5. If `herdr-app status` works, show it: `herdr-app do space.new --name "<title>" --folder <root> --focus false`.
6. Tell the user the thread's name and folder.

Ask before creating one the user didn't ask for. A small change in one repo doesn't need a thread.

## Branches

Name each branch for the work in that repo, not for the thread: in a thread that spans repos, each one may do something different. Follow the repo's own rules, in this order:

1. What the user asked for.
2. What its instructions say (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`).
3. The pattern of its recent branches: `git branch -r --sort=-committerdate`.
4. Otherwise `<type>/<short-description>`: `feat/bid-timer`, `fix/login-redirect`, `docs/setup`, `refactor/...`, `chore/...`.

If the pattern needs a ticket number you don't have, ask for it. Without `--branch` the name is `threads/<slug>/<repo>`, a placeholder that says nothing about the work: rename it before the first push, with `git branch -m <name>` in the worktree. Don't rename a branch that was already pushed unless the user asks. Switching branches in a worktree is fine too: archive and restore keep the one it's on.

## Work in one

- Edit only inside the thread's worktrees, `<root>/<repo>/`, never the main clones. Each repo's own instructions still apply there.
- Resuming: read `AGENTS.md` and `HANDOFF.md` in the root, then `thread show <slug>`.
- Before you stop, update `HANDOFF.md`: what is decided, verified, open, and next. Notes and plans go in `docs/`.
- If you were started as a helper, write to `docs/notes/` and leave `HANDOFF.md` to the coordinator.

## Finish one

Only when the user asks. First write `SUMMARY.md` in the thread's folder, or update it if the thread was archived before. Keep it to about a page, for someone who wasn't there:

- What the task was and how it ended: done, partly done or dropped, and why.
- What changed in each repo: branches, commits or PRs, and whether they were merged. Check with git, don't go from memory.
- Decisions worth remembering, with what was tried and rejected.
- What's left undone.

Copy anything worth keeping that only exists in a worktree, such as notes or test results, into `docs/`. Leave out secrets and what's in ignored files like `.env`.

Then:

- `thread archive <slug> --dry-run`, then without it. It removes the worktrees and keeps the folder and branches. Run it from outside the worktrees, or your own shell is in the way.
- Git-ignored files (`.env`, local databases, build output) go with the worktrees. The dry run lists them as warnings: tell the user first.
- If it's blocked, tell the user what is in the way and stop. Never delete, ignore, stash or move files, or close programs, to clear a blocker.
- If it stopped partway, the thread shows as `archiving`: run it again, or `thread restore <slug>` to go back.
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
    return Path(os.environ.get("THREAD_DIR", home() / "sources" / "threads")).absolute()


def source_roots():
    raw = os.environ.get("THREAD_SOURCE_ROOTS")
    roots = raw.split(":") if raw else [str(home() / "sources")]
    return [Path(r).absolute() for r in roots if r]


def state_dir():
    xdg = os.environ.get("XDG_STATE_HOME", str(home() / ".local" / "state"))
    return Path(os.environ.get("THREAD_STATE_DIR", Path(xdg) / "thread"))


def git(*args, cwd=None, check=True):
    env = {k: v for k, v in os.environ.items() if k not in GIT_OVERRIDES}
    proc = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, errors="surrogateescape", env=env
    )
    if check and proc.returncode != 0:
        raise ThreadError(
            "git_failed",
            f"git {' '.join(args)} failed",
            {"stderr": proc.stderr.strip(), "cwd": str(cwd) if cwd else None},
        )
    return proc


@contextlib.contextmanager
def locked(path):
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
    load(slug)
    return locked(root_of(slug) / ".thread" / "lock")


def read_generation():
    try:
        return int((state_dir() / "generation").read_text().strip() or 0)
    except (OSError, ValueError):
        return 0


def bump_generation():
    # Only a refresh signal, and the work is already done: never fail because of it.
    with contextlib.suppress(OSError, ThreadError):
        state_dir().mkdir(parents=True, exist_ok=True)
        with locked(state_dir() / "generation.lock"):
            write_atomic(state_dir() / "generation", f"{read_generation() + 1}\n")


def write_atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    with open(tmp, "w") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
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
    return read_manifest(path, slug)


def read_manifest(path, slug):
    def bad(why):
        return ThreadError("unreadable", f"{path}: {why}")

    try:
        manifest = json.loads(path.read_text())
    except (OSError, ValueError) as exc:
        raise bad(exc)
    if not isinstance(manifest, dict):
        raise bad("not a thread manifest")
    if not isinstance(manifest.get("v"), int) or manifest["v"] > SCHEMA:
        raise bad(f"version {manifest.get('v')!r} needs a newer thread command")
    if manifest.get("slug") != slug:
        raise bad(f"is for {manifest.get('slug')!r}, not {slug!r}")
    if manifest.get("state") not in STATES:
        raise bad(f"unknown state {manifest.get('state')!r}")
    for field in ("id", "title", "created_at", "updated_at"):
        if not isinstance(manifest.get(field), str):
            raise bad(f"no {field}")
    if not isinstance(manifest.get("checkouts"), list):
        raise bad("no checkouts")
    for c in manifest["checkouts"]:
        ok = isinstance(c, dict) and all(isinstance(c.get(k), str) for k in ("key", "repo", "branch"))
        if not ok or not NAME_RE.match(c["key"]) or not BRANCH_RE.match(c["branch"]):
            raise bad("a worktree entry is damaged")
        if not isinstance(c.get("made", ""), str):
            raise bad("a worktree entry is damaged")
    return manifest


def auto_branch(slug, key):
    return f"threads/{slug}/{key}"


def made_branch(slug, record):
    """The branch the thread made for this worktree: the only one it may delete."""
    return record.get("made") or auto_branch(slug, record["key"])


def save(manifest):
    slug = manifest["slug"]
    named = any(c["branch"] != auto_branch(slug, c["key"]) or "made" in c for c in manifest["checkouts"])
    manifest["v"] = 2 if named else 1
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


def branch_of(wt):
    return (wt.get("branch") or "").removeprefix("refs/heads/") or None


def was_renamed(source, old, new):
    """Whether `new` is `old` after git branch -m, not a separate branch."""
    if ref_exists(source, f"refs/heads/{old}"):
        return False
    log = git("reflog", "show", "--format=%gs", f"refs/heads/{new}", cwd=source, check=False).stdout
    return any(line.startswith(f"Branch: renamed refs/heads/{old} to ") for line in log.splitlines())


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
            manifest = read_manifest(path, child.name)
        except ThreadError as exc:
            rows.append({"slug": child.name, "state": "unreadable", "error": exc.message})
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
    title = " ".join(args.title.split())  # a newline could add headings to AGENTS.md
    slug = args.slug or slugify(title)
    check_name("slug", slug)
    root = root_of(slug)
    threads_dir().mkdir(parents=True, exist_ok=True)
    with locked(threads_dir() / ".lock"):
        if root.exists():
            existing = load(slug) if manifest_path(root).is_file() else None
            if existing and args.request_id and existing.get("request_id") == args.request_id:
                return {"slug": slug, "root": str(root), "created": False, "matched_request": True}
            raise ThreadError(
                "conflict",
                f"{root} already exists",
                {"slug": slug, "root": str(root), "is_thread": existing is not None},
            )
        # Built aside and renamed, so a crash can't leave half a thread holding the name.
        part = threads_dir() / f".new-{slug}-{secrets.token_hex(4)}"
        stamp = now()
        try:
            (part / "docs").mkdir(parents=True)
            (part / "AGENTS.md").write_text(AGENTS_TEMPLATE.format(title=title, slug=slug))
            (part / "CLAUDE.md").write_text("@AGENTS.md\n")
            (part / "HANDOFF.md").write_text(HANDOFF_TEMPLATE.format(title=title))
            write_atomic(manifest_path(part), json.dumps({
                "v": 1,
                "id": f"th_{secrets.token_hex(6)}",
                "slug": slug,
                "title": title,
                "state": "active",
                "created_at": stamp,
                "updated_at": stamp,
                "request_id": args.request_id,
                "checkouts": [],
                "journal": None,
            }, indent=2) + "\n")
            os.rename(part, root)
        except BaseException:
            shutil.rmtree(part, ignore_errors=True)
            raise
    bump_generation()
    return {"slug": slug, "root": str(root), "created": True, "matched_request": False}


def cmd_add(args):
    slug = thread_from(args)
    source = find_repo(args.repo)
    key = args.key or args.repo
    if not args.key and not NAME_RE.match(key):
        raise ThreadError(
            "invalid", f"{key!r} can't be a folder name here: pass --key with lowercase letters, digits and dashes",
            exit_code=2,
        )
    check_name("key", key)
    root = root_of(slug)
    if args.branch and not BRANCH_RE.match(args.branch):
        raise ThreadError("invalid", f"{args.branch!r} isn't a valid branch name", exit_code=2)
    branch = args.branch or auto_branch(slug, key)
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
        if existing and not path.is_dir():
            raise ThreadError("conflict", missing_worktree(path, source))
        if record:
            on = (branch_of(existing) if existing else None) or record["branch"]
            if args.branch and args.branch != on:
                raise ThreadError(
                    "conflict", f"{key} is already on {on}: rename it there with git branch -m {args.branch}"
                )
            branch = on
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
            if args.branch and not record and ref_exists(source, f"refs/heads/{branch}"):
                raise ThreadError(
                    "conflict",
                    f"{branch} already exists in {args.repo}: pick another name,"
                    " or add it without --branch and switch to that one in the worktree",
                    {"ref": f"refs/heads/{branch}"},
                )
            for remote in remotes if not record else ():
                if not is_ancestor(source, remote, base):
                    raise ThreadError(
                        "conflict",
                        f"{remote} already exists, maybe from another machine:"
                        f" pick another {'--branch' if args.branch else '--key'}",
                        {"remote_ref": remote},
                    )
            for old in () if record else (f"refs/heads/{branch}", f"refs/threads/{slug}/{key}"):
                if ref_exists(source, old) and not is_ancestor(source, old, base):
                    raise ThreadError(
                        "conflict",
                        f"{old} has commits from an earlier thread: pass --base {old} to continue them,"
                        " or another --key",
                        {"ref": old},
                    )
            if ref_exists(source, f"refs/heads/{branch}"):
                elsewhere = branch_checkout(source, branch)
                if elsewhere:
                    raise ThreadError("conflict", f"{branch} is checked out at {elsewhere}")
                if record:
                    git("worktree", "add", "--relative-paths", str(path), branch, cwd=source)
                else:
                    git("worktree", "add", "--relative-paths", "-B", branch, str(path), base, cwd=source)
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
                **({"made": branch} if args.branch else {}),
            })
            save(manifest)
    bump_generation()
    return {"key": key, "repo": args.repo, "path": str(path), "branch": branch, "created": True}


def missing_worktree(path, source):
    return (
        f"{path} is gone, but git still has a worktree there: if it was moved or renamed, move it back;"
        f" if it was deleted, run git worktree prune in {source}"
    )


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
    if not out:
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
    return {k: v for k, v in item.items() if k not in ("source", "oids")}


def plan_result(slug, state, items):
    return {
        "slug": slug,
        "state": state,
        "blocked": any(i["blockers"] for i in items),
        "checkouts": [public(i) for i in items],
    }


def index_entries(path):
    """(tag, mode, object id, name) for each file in the index; the tag shows hidden-change flags"""
    entries = []
    for line in git("ls-files", "-v", "-s", "-z", cwd=path).stdout.split("\0"):
        if line:
            meta, _, name = line.partition("\t")
            tag, mode, oid, _ = meta.split()
            entries.append((tag, mode, oid, name))
    return entries


def hidden_changes(path, entries):
    """Changed files git status skips: marked assume-unchanged (lowercase tag) or skip-worktree (S)."""
    changed = []
    for tag, mode, oid, name in entries:
        file = path / name
        if not (tag.islower() or tag == "S") or not os.path.lexists(file) or mode == "160000":
            continue
        if file.is_symlink() or not file.is_file():
            changed.append(name)
        elif git("hash-object", "--", name, cwd=path).stdout.strip() != oid:
            changed.append(name)
    return changed


def few(names):
    return ", ".join(names[:3]) + (f" and {len(names) - 3} more" if len(names) > 3 else "")


def unrecorded(root, manifest, worktrees_only=False):
    """Repos and worktrees in the thread's folder that its manifest doesn't know."""
    keys = {c["key"] for c in manifest["checkouts"]}
    items = []
    for child in sorted(root.iterdir()):
        dot = child / ".git"
        if child.name in keys or child.is_symlink() or not dot.exists():
            continue
        if worktrees_only and not dot.is_file():
            continue
        items.append({
            "key": child.name, "repo": None, "refs": [], "warnings": [],
            "blockers": [f"{child} is a git checkout this thread doesn't track: move it out, or back to its old name"],
        })
    return items


def inspect_for_archive(root, record, resuming):
    path = root / record["key"]
    item = {"key": record["key"], "repo": record["repo"], "blockers": [], "warnings": []}
    try:
        item["source"] = source = find_repo(record["repo"])
    except ThreadError:
        item["blockers"].append(f"repo {record['repo']} not found under the source roots")
        return item
    # Set just before a removal starts, so it tells an unfinished one from a moved folder.
    started = resuming and record.get("archived_head")
    wt = worktree_at(source, path)
    if not path.exists():
        item["action"] = "already_removed"
        if wt and not started:
            item["blockers"].append(missing_worktree(path, source))
        return item
    item["action"] = "remove"
    if not wt:
        item["blockers"].append(f"{path} isn't a worktree of {record['repo']}")
        return item
    item["head"] = wt["HEAD"]
    if "locked" in wt:
        item["blockers"].append("the worktree is locked: git worktree unlock")
    item["branch"] = branch_of(wt)
    if not item["branch"]:
        item["blockers"].append("not on a branch: switch to one, or make one with git switch -c")
    else:
        slug, made = root.name, made_branch(root.name, record)
        if made != item["branch"] and was_renamed(source, made, item["branch"]):
            made = item["branch"]
        if made != auto_branch(slug, record["key"]):
            item["made"] = made
        if made != item["branch"] and ref_exists(source, f"refs/heads/{made}"):
            left = git(
                "rev-list", "--count", f"refs/heads/{made}", "--not", "HEAD", "--remotes", cwd=path
            ).stdout.strip()
            if left != "0":
                item["warnings"].append(f"{made} has {plural(left, 'commit')} that {item['branch']} doesn't")
    # Without its .git file, git would answer for whatever repo is further up.
    status = git("status", "--porcelain=v1", "-uall", cwd=path, check=False) if (path / ".git").is_file() else None
    if status is None or status.returncode != 0:
        item["blockers"].append(
            f"its removal was interrupted: check {path} for anything new, then delete that folder"
            if started else f"git can't read {path}"
        )
        return item
    lines = status.stdout.splitlines()
    untracked = sum(1 for line in lines if line.startswith("??"))
    changed = len(lines) - untracked
    if started == wt["HEAD"] and changed and all(line.startswith(" D") for line in lines):
        item["force"] = True  # what an interrupted removal leaves; every missing file is in the commit
        changed = 0
    if changed:
        item["blockers"].append(f"{plural(changed, 'changed file')} not committed")
    if untracked:
        item["blockers"].append(f"{plural(untracked, 'new file')} not committed")
    entries = index_entries(path)
    hidden = hidden_changes(path, entries)
    if hidden:
        item["blockers"].append(f"changes git was told to ignore (skip-worktree or assume-unchanged): {few(hidden)}")
    modules = [name for _, mode, _, name in entries if mode == "160000"]
    if modules:
        kept = Path(git("rev-parse", "--absolute-git-dir", cwd=path).stdout.strip()) / "modules"
        used = [m for m in modules if (path / m).is_dir() and any((path / m).iterdir())]
        if used or kept.exists():
            item["blockers"].append(f"has submodules checked out: git can't remove it safely ({few(used or modules)})")
        else:
            item["force"] = True  # git refuses any submodule, even one never checked out
    ignored = git(
        "ls-files", "-o", "-i", "--exclude-standard", "--directory", "--no-empty-directory", "-z", cwd=path
    ).stdout.split("\0")[:-1]
    repos = [name for name in ignored if (path / name / ".git").exists()]
    if repos:
        item["blockers"].append(f"has other git repos inside: {few(repos)}")
    if ignored:
        item["warnings"].append(f"{plural(len(ignored), 'ignored item')} will be deleted: {few(ignored)}")
    users = processes_in(path)
    if users is None:
        item["warnings"].append("couldn't check for programs running inside it")
    elif users:
        names = ", ".join(f"{u['name']} ({u['pid']})" for u in users)
        item["blockers"].append(f"in use by {names}")
    local_only = git("rev-list", "--count", "HEAD", "--not", "--remotes", cwd=path).stdout.strip()
    if local_only != "0":
        item["warnings"].append(f"{plural(local_only, 'commit')} only on this machine")
    return item


def missing_summary(root):
    path = root / "SUMMARY.md"
    if path.is_file() and path.stat().st_size:
        return []
    return ["no SUMMARY.md: write what this thread did and decided, for the record"]


def cmd_archive(args):
    slug = args.slug or resolve_path(Path.cwd())
    if not slug:
        raise ThreadError("invalid", "not inside a thread; pass a slug", exit_code=2)
    root = root_of(slug)
    with thread_lock(slug):
        manifest = load(slug)
        if manifest["state"] == "archived":
            return {**plan_result(slug, "archived", []), "archived": False}
        resuming = manifest["state"] == "archiving"
        items = [inspect_for_archive(root, c, resuming) for c in manifest["checkouts"]]
        items += unrecorded(root, manifest, worktrees_only=True)
        plan = {**plan_result(slug, manifest["state"], items), "warnings": missing_summary(root)}
        if args.dry_run:
            return plan
        if plan["blocked"]:
            raise ThreadError("blocked", f"can't archive {slug} yet", plan)
        manifest["state"] = "archiving"
        manifest["journal"] = manifest.get("journal") or {"op": "archive", "started_at": now()}
        save(manifest)
        try:
            for item, record in zip(items, manifest["checkouts"]):
                archive_one(slug, root, record, item, resuming, manifest)
        except ThreadError:
            bump_generation()
            raise
        manifest["state"] = "archived"
        manifest["journal"] = None
        manifest["archived_at"] = now()
        save(manifest)
    bump_generation()
    return {**done(plan), "state": "archived", "archived": True}


def archive_one(slug, root, record, item, resuming, manifest):
    source, path = item["source"], root / record["key"]
    archive_ref = f"refs/threads/{slug}/{record['key']}"
    if item["action"] == "remove":
        # Removing the others took time: look again right before this one.
        item = inspect_for_archive(root, record, resuming)
        if item["blockers"]:
            raise ThreadError(
                "blocked",
                f"stopped partway: {record['key']} changed meanwhile."
                f" Run thread archive {slug} again, or thread restore {slug} to go back",
                plan_result(slug, "archiving", [item]),
            )
    if item["action"] == "remove":
        # The ref keeps the commit reachable even if the branch is deleted later.
        git("update-ref", archive_ref, item["head"], cwd=source)
        record["archived_head"] = item["head"]
        record["branch"] = item["branch"]
        if "made" in item:
            record["made"] = item["made"]
        save(manifest)
        # Git's own last check for new files follows this setting, so don't let a user's config hide them.
        git(
            "-c", "status.showUntrackedFiles=all", "worktree", "remove",
            *(["--force"] if item.get("force") else []), str(path), cwd=source,
        )
        return
    if worktree_at(source, path):
        git("worktree", "remove", str(path), cwd=source)
    if "archived_head" not in record and ref_exists(source, f"refs/heads/{record['branch']}"):
        head = git("rev-parse", f"refs/heads/{record['branch']}", cwd=source).stdout.strip()
        git("update-ref", archive_ref, head, cwd=source)
        record["archived_head"] = head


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
        item["action"] = "already_restored"
        item["branch"] = branch_of(wt)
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
            record.pop("archived_head", None)
        manifest["state"] = "active"
        manifest["journal"] = None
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
    made = made_branch(slug, record)
    branch, current = f"refs/heads/{made}", f"refs/heads/{record['branch']}"
    # A branch the thread didn't make stays, so its commits are safe.
    staying = [current] if current != branch and ref_exists(source, current) else []
    item["staying"] = [ref.removeprefix("refs/heads/") for ref in staying]
    item["oids"] = {}
    for ref in (branch, f"refs/threads/{slug}/{record['key']}"):
        if not ref_exists(source, ref):
            continue
        # What the branch holds is already reported for the branch.
        known = staying + ([branch] if ref != branch and branch in item["refs"] else [])
        local_only = git("rev-list", "--count", ref, "--not", "--remotes", *known, cwd=source).stdout.strip()
        item["refs"].append(ref)
        item["oids"][ref] = git("rev-parse", ref, cwd=source).stdout.strip()
        if local_only != "0":
            what = made if ref == branch else f"the archived copy of {record['branch']}"
            item["blockers"].append(
                f"{what} has {plural(local_only, 'commit')} only on this machine:"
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
        items += unrecorded(root, manifest)
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        plan = {
            **plan_result(slug, manifest["state"], items),
            "root": str(root),
            "trash": str(tdir / ".trash" / f"{slug}-{stamp}"),
            "untouched": ["main clones", "remote branches", "provider history and memory"]
            + ([] if args.refs else ["local branches and archive refs"])
            + [f"{i['repo']} branch {b} (not made by this thread)" for i in items for b in i.get("staying", [])],
        }
        if args.dry_run:
            return plan
        if plan["blocked"]:
            raise ThreadError("blocked", f"can't delete {slug} yet", plan)
        if not args.yes:
            if not sys.stdin.isatty() or not sys.stderr.isatty():
                raise ThreadError("invalid", "pass --yes to delete without a prompt", plan, exit_code=2)
            print(human_delete(plan), file=sys.stderr)
            print(f"Delete {slug}? [y/N] ", end="", file=sys.stderr, flush=True)
            if sys.stdin.readline().strip().lower() != "y":
                raise ThreadError("cancelled", "nothing deleted")
        Path(plan["trash"]).parent.mkdir(exist_ok=True)
        os.rename(root, plan["trash"])
        for item, shown in zip(items, plan["checkouts"]):
            for ref in item["refs"]:
                # Only as inspected: a branch that moved since then stays.
                gone = git("update-ref", "-d", ref, item["oids"][ref], cwd=item["source"], check=False)
                if gone.returncode != 0:
                    shown["refs"] = [r for r in shown["refs"] if r != ref]
                    shown.setdefault("kept", []).append(ref)
    bump_generation()
    return {**plan, "state": "deleted"}


def skill_file():
    digest = hashlib.sha256(SKILL.encode()).hexdigest()[:12]
    return f"{SKILL}\n<!-- Written by `thread skill install`, {digest}. Run it again to update. -->\n"


def is_linked(path):
    return any(p.is_symlink() for p in (path, path.parent, path.parent.parent))


def skill_state(path):
    """missing, current, outdated (an older one of ours), or edited (anything else)"""
    if is_linked(path):
        return "edited"
    if not path.exists():
        return "missing"
    if not path.is_file():
        return "edited"
    text = path.read_text(errors="replace")
    if text == skill_file():
        return "current"
    mark = SKILL_MARK.search(text)
    ours = mark and hashlib.sha256(text[:mark.start()].encode()).hexdigest()[:12] == mark[1]
    return "outdated" if ours else "edited"


def change_skill(action, item):
    path, before = Path(item["path"]), item["state"]
    if action == "uninstall":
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
    links = [i["path"] for i in items if is_linked(Path(i["path"]))]
    if links:
        raise ThreadError("conflict", f"{links[0]} is a link, managed elsewhere", {"skills": items})
    edited = [i["path"] for i in items if i["state"] == "edited"]
    if edited and not args.force:
        raise ThreadError("conflict", f"{edited[0]} was changed by hand; --force replaces it", {"skills": items})
    for item in items:
        try:
            change_skill(args.action, item)
        except OSError as exc:
            item["state"], item["error"] = "failed", str(exc)
    failed = [i for i in items if i["state"] == "failed"]
    if failed:
        raise ThreadError("failed", f"{failed[0]['agent']}: {failed[0]['error']}", {"skills": items})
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
    lines = lines or ["no worktrees"]
    lines += [f"! {w}" for w in data.get("warnings", [])]
    return "\n".join(lines)


def human(command, data):
    if command == "skill":
        return "\n".join(f"{i['agent']}: {i['state'].replace('missing', 'not installed')} ({i['path']})" for i in data["skills"])
    if command == "delete":
        if data["state"] != "deleted":
            return human_delete(data)
        refs = sum(len(c["refs"]) for c in data["checkouts"])
        kept = [ref for c in data["checkouts"] for ref in c.get("kept", [])]
        return (
            f"{data['slug']}: deleted, folder in {data['trash']}"
            + (f", {plural(refs, 'ref')} deleted" if refs else "")
            + (f"\nkept, git couldn't delete: {', '.join(kept)}" if kept else "")
        )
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
    s.add_argument("--branch", help="name for its new branch (default: threads/<slug>/<key>)")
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
    envelope = {"v": ANSWER, "host": {"hostname": socket.gethostname()}}
    try:
        try:
            data = COMMANDS[args.command](args)
        except ThreadError:
            raise
        except Exception as exc:  # callers read JSON, so even a bug must answer in it
            raise ThreadError("internal", f"{type(exc).__name__}: {exc}") from exc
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
