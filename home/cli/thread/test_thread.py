import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import thread

GIT_ENV = {
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
}


def sh(*args, cwd):
    subprocess.run(args, cwd=cwd, check=True, capture_output=True)


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.sources = self.home / "sources"
        self.threads = self.sources / "threads"
        env = mock.patch.dict(os.environ, {
            **GIT_ENV,
            "HOME": str(self.home),
            "THREAD_DIR": str(self.threads),
            "THREAD_SOURCE_ROOTS": str(self.sources),
            "THREAD_STATE_DIR": str(self.home / "state"),
        })
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("CLAUDE_CONFIG_DIR", None)
        os.environ.pop("CODEX_HOME", None)
        self.repo("nix-base")
        self.repo("herdr-app")

    def repo(self, name):
        path = self.sources / name
        path.mkdir(parents=True)
        sh("git", "init", "-q", "-b", "main", cwd=path)
        (path / "README").write_text(name)
        sh("git", "add", ".", cwd=path)
        sh("git", "commit", "-q", "-m", "init", cwd=path)
        return path

    def run_cli(self, *argv, cwd=None):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.chdir(cwd or self.home):
            code = thread.main(["--json", *argv])
        result = json.loads(out.getvalue())
        result["exit"] = code
        return result

    def ok(self, *argv, cwd=None):
        result = self.run_cli(*argv, cwd=cwd)
        self.assertTrue(result["ok"], result)
        return result["data"]

    def err(self, code, *argv, cwd=None):
        result = self.run_cli(*argv, cwd=cwd)
        self.assertFalse(result["ok"], result)
        self.assertEqual(result["error"]["code"], code, result)
        return result

class ThreadTest(Base):
    def test_new_creates_layout(self):
        data = self.ok("new", "--title", "Customize Herdr!")
        root = Path(data["root"])
        self.assertEqual(data["slug"], "customize-herdr")
        for name in ("AGENTS.md", "CLAUDE.md", "HANDOFF.md", "docs", ".thread/thread.json"):
            self.assertTrue((root / name).exists(), name)
        self.assertEqual((root / "CLAUDE.md").read_text(), "@AGENTS.md\n")

    def test_new_retry_with_same_request_id(self):
        self.ok("new", "--title", "A", "--request-id", "r1")
        again = self.ok("new", "--title", "A", "--request-id", "r1")
        self.assertFalse(again["created"])
        self.assertTrue(again["matched_request"])
        self.err("conflict", "new", "--title", "A", "--request-id", "r2")
        self.err("conflict", "new", "--title", "A")

    def test_new_rejects_bad_slug(self):
        result = self.err("invalid", "new", "--title", "x", "--slug", "Bad/Slug")
        self.assertEqual(result["exit"], 2)
        self.err("invalid", "new", "--title", "!!!")

    def test_json_flag_after_command(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(thread.sys.stdout, "isatty", return_value=True):
            thread.main(["host", "--json"])
        self.assertTrue(json.loads(out.getvalue())["ok"])

    def test_bumps_generation(self):
        before = self.ok("host")["generation"]
        self.ok("new", "--title", "A")
        self.assertEqual(self.ok("host")["generation"], before + 1)

    def test_repos_excludes_threads_and_worktrees(self):
        self.ok("new", "--title", "A")
        self.ok("add", "nix-base", "--thread", "a")
        self.assertEqual([r["name"] for r in self.ok("repos")], ["herdr-app", "nix-base"])

    def test_add_creates_branch_and_worktree(self):
        self.ok("new", "--title", "A")
        data = self.ok("add", "nix-base", "--thread", "a")
        self.assertEqual(data["branch"], "threads/a/nix-base")
        self.assertTrue(data["created"])
        path = Path(data["path"])
        self.assertEqual(path, self.threads / "a" / "nix-base")
        head = subprocess.run(
            ["git", "branch", "--show-current"], cwd=path, capture_output=True, text=True
        ).stdout.strip()
        self.assertEqual(head, "threads/a/nix-base")

    def test_add_is_idempotent(self):
        self.ok("new", "--title", "A")
        self.ok("add", "nix-base", "--thread", "a")
        again = self.ok("add", "nix-base", "--thread", "a")
        self.assertFalse(again["created"])
        self.assertEqual(len(thread.load("a")["checkouts"]), 1)

    def test_add_infers_thread_from_cwd(self):
        root = Path(self.ok("new", "--title", "A")["root"])
        self.ok("add", "nix-base", cwd=root)
        self.ok("add", "herdr-app", cwd=root / "nix-base")
        self.assertEqual([c["key"] for c in thread.load("a")["checkouts"]], ["nix-base", "herdr-app"])

    def test_damaged_manifests(self):
        self.ok("new", "--title", "Good")
        root = Path(self.ok("new", "--title", "A")["root"])
        path = root / ".thread" / "thread.json"
        good = json.loads(path.read_text())
        bad = [b"{", b"{}", b"null", b"\xff", *(json.dumps({**good, **change}).encode() for change in (
            {"v": 99}, {"state": "paused"}, {"slug": "b"},
            {"checkouts": [{"key": "../x", "repo": "nix-base", "branch": "threads/a/../x"}]},
        ))]
        for data in bad:
            path.write_bytes(data)
            rows = {row["slug"]: row["state"] for row in self.ok("list")}
            self.assertEqual(rows, {"good": "active", "a": "unreadable"}, data)
            for command in (["show", "a"], ["archive", "a"], ["new", "--title", "A"]):
                self.err("unreadable", *command)
            self.assertEqual(path.read_bytes(), data)

    def test_any_failure_answers_in_json(self):
        with mock.patch.object(thread, "list_repos", side_effect=OSError("disk")):
            self.assertIn("disk", self.err("internal", "repos")["error"]["message"])
        self.ok("new", "--title", "A")
        (self.home / "state" / "generation").write_text("junk")
        self.ok("list")

    def test_crash_in_new_leaves_name_free(self):
        with mock.patch.object(thread.os, "rename", side_effect=OSError("disk")):
            self.err("internal", "new", "--title", "A")
        self.assertEqual([p.name for p in self.threads.iterdir()], [".lock"])
        self.ok("new", "--title", "A")

    def test_title_stays_one_line(self):
        root = Path(self.ok("new", "--title", "x\n## Goal\ny")["root"])
        self.assertEqual((root / "AGENTS.md").read_text().splitlines()[0], "# x ## Goal y")

    def test_git_env_and_relative_dir(self):
        self.ok("new", "--title", "A")
        with mock.patch.dict(os.environ, {"GIT_DIR": str(self.sources / "herdr-app" / ".git")}):
            self.ok("add", "nix-base", "--thread", "a")
        with mock.patch.dict(os.environ, {"THREAD_DIR": "threads"}):
            path = Path(self.ok("add", "herdr-app", "--thread", "a", cwd=self.sources)["path"])
        self.assertEqual(path, self.threads / "a" / "herdr-app")
        for name in ("nix-base", "herdr-app"):
            self.assertEqual((self.threads / "a" / name / "README").read_text(), name)

    def test_add_after_folder_deleted(self):
        self.ok("new", "--title", "A")
        path = Path(self.ok("add", "nix-base", "--thread", "a")["path"])
        shutil.rmtree(path)
        self.assertIn("git worktree prune", self.err("conflict", "add", "nix-base", "--thread", "a")["error"]["message"])
        sh("git", "worktree", "prune", cwd=self.sources / "nix-base")
        self.ok("add", "nix-base", "--thread", "a")
        self.assertTrue(path.is_dir())

    def test_repo_name_needs_key(self):
        self.repo("My_Repo.nvim")
        self.ok("new", "--title", "A")
        self.assertIn("--key", self.err("invalid", "add", "My_Repo.nvim", "--thread", "a")["error"]["message"])
        self.ok("add", "My_Repo.nvim", "--thread", "a", "--key", "my-repo")

    def test_missing_thread_leaves_no_folder(self):
        self.err("not_found", "add", "nix-base", "--thread", "ghost")
        self.err("not_found", "archive", "ghost")
        self.err("not_found", "restore", "ghost")
        self.assertFalse((self.threads / "ghost").exists())

    def test_add_outside_thread_needs_flag(self):
        self.err("invalid", "add", "nix-base")

    def test_two_worktrees_of_one_repo(self):
        self.ok("new", "--title", "A")
        self.ok("add", "nix-base", "--thread", "a")
        alt = self.ok("add", "nix-base", "--thread", "a", "--key", "nix-base-alt")
        self.assertEqual(alt["branch"], "threads/a/nix-base-alt")

    def test_two_threads_share_a_repo(self):
        self.ok("new", "--title", "A")
        self.ok("new", "--title", "B")
        self.ok("add", "nix-base", "--thread", "a")
        self.ok("add", "nix-base", "--thread", "b")

    def test_key_taken_by_other_repo(self):
        self.ok("new", "--title", "A")
        self.ok("add", "nix-base", "--thread", "a", "--key", "x")
        self.err("conflict", "add", "herdr-app", "--thread", "a", "--key", "x")

    def test_unknown_repo(self):
        self.ok("new", "--title", "A")
        result = self.err("invalid", "add", "nope", "--thread", "a")
        self.assertIn("nix-base", result["error"]["details"]["available"])

    def test_recovers_worktree_missing_from_manifest(self):
        self.ok("new", "--title", "A")
        sh("git", "worktree", "add", "-q", "-b", "threads/a/nix-base",
           str(self.threads / "a" / "nix-base"), cwd=self.sources / "nix-base")
        data = self.ok("add", "nix-base", "--thread", "a")
        self.assertTrue(data["created"])
        self.assertEqual(len(thread.load("a")["checkouts"]), 1)

    def test_remote_branch_from_another_machine(self):
        self.ok("new", "--title", "A")
        source = self.sources / "nix-base"
        remote = self.home / "remote.git"
        sh("git", "clone", "-q", "--bare", str(source), str(remote), cwd=self.home)
        other = self.home / "other"
        sh("git", "clone", "-q", str(remote), str(other), cwd=self.home)
        sh("git", "checkout", "-q", "-b", "threads/a/nix-base", cwd=other)
        (other / "x").write_text("x")
        sh("git", "add", ".", cwd=other)
        sh("git", "commit", "-q", "-m", "other machine", cwd=other)
        sh("git", "push", "-q", "origin", "threads/a/nix-base", cwd=other)
        sh("git", "remote", "add", "origin", str(remote), cwd=source)
        sh("git", "fetch", "-q", "origin", cwd=source)
        self.err("conflict", "add", "nix-base", "--thread", "a", "--base", "main")
        self.ok("add", "nix-base", "--thread", "a", "--key", "nix-base-2", "--base", "main")

    def test_add_with_branch(self):
        self.ok("new", "--title", "A")
        data = self.ok("add", "nix-base", "--thread", "a", "--branch", "feat/bid-timer")
        self.assertEqual(data["branch"], "feat/bid-timer")
        manifest = thread.load("a")
        self.assertEqual((manifest["v"], manifest["checkouts"][0]["made"]), (2, "feat/bid-timer"))
        again = self.ok("add", "nix-base", "--thread", "a")
        self.assertEqual((again["created"], again["branch"]), (False, "feat/bid-timer"))
        self.err("conflict", "add", "nix-base", "--thread", "a", "--branch", "feat/other")
        shutil.rmtree(data["path"])
        sh("git", "worktree", "prune", cwd=self.sources / "nix-base")
        self.assertEqual(self.ok("add", "nix-base", "--thread", "a")["branch"], "feat/bid-timer")

    def test_automatic_branches_stay_readable_by_older_versions(self):
        self.ok("new", "--title", "A")
        self.assertEqual(thread.load("a")["v"], 1)
        self.ok("add", "nix-base", "--thread", "a")
        self.assertEqual(thread.load("a")["v"], 1)
        self.assertEqual(self.run_cli("show", "a")["v"], 1)

    def test_add_never_takes_over_a_branch(self):
        self.ok("new", "--title", "A")
        sh("git", "branch", "taken", cwd=self.sources / "nix-base")
        for name in ("main", "taken"):
            self.err("conflict", "add", "nix-base", "--thread", "a", "--branch", name)
        self.assertEqual(thread.load("a")["checkouts"], [])

    def test_branch_names_match_git(self):
        names = ("feat/x", "JIRA-12_fix.y", "a/b/c", "x@y", "é", "-x", "/x", "x/", "x//y", "x..y", ".x", "a/.x",
                 "x.lock", "a.lock/b", "x.", "x y", "x~1", "x^", "x:y", "x?", "x*", "x[", "x\\y", "x@{1}", "x\n", "")
        for name in names:
            git = subprocess.run(["git", "check-ref-format", "--branch", name], capture_output=True).returncode == 0
            self.assertEqual(bool(thread.BRANCH_RE.match(name)), git, repr(name))

    def test_show_reports_changes(self):
        self.ok("new", "--title", "A")
        path = Path(self.ok("add", "nix-base", "--thread", "a")["path"])
        (path / "README").write_text("changed")
        (path / "new.txt").write_text("new")
        checkout = self.ok("show", "a")["checkouts"][0]
        self.assertEqual((checkout["dirty"], checkout["untracked"]), (1, 1))
        self.assertEqual(checkout["current_branch"], "threads/a/nix-base")

    def test_list_and_resolve(self):
        self.ok("new", "--title", "A")
        self.ok("new", "--title", "B")
        self.assertEqual(sorted(r["slug"] for r in self.ok("list")), ["a", "b"])
        self.assertEqual(self.ok("resolve", str(self.threads / "b" / "docs"))["slug"], "b")
        self.err("not_found", "resolve", str(self.sources / "nix-base"))
        self.err("not_found", "show", "zzz")

    def test_list_hides_archived(self):
        self.ok("new", "--title", "A")
        manifest = thread.load("a")
        manifest["state"] = "archived"
        thread.save(manifest)
        self.assertEqual(self.ok("list"), [])
        self.assertEqual(len(self.ok("list", "--include-archived")), 1)
        self.err("conflict", "add", "nix-base", "--thread", "a")


class ArchiveBase(Base):
    def setUp(self):
        super().setUp()
        self.ok("new", "--title", "A")
        self.nb = Path(self.ok("add", "nix-base", "--thread", "a")["path"])
        self.ha = Path(self.ok("add", "herdr-app", "--thread", "a")["path"])

    def git_out(self, *args, cwd):
        return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True).stdout.strip()

    def commit(self, path, name):
        (path / name).write_text(name)
        sh("git", "add", name, cwd=path)
        sh("git", "commit", "-q", "-m", name, cwd=path)

    def blockers(self, result, key):
        checkouts = result["error"]["details"]["checkouts"]
        return next(c for c in checkouts if c["key"] == key)["blockers"]

class ArchiveTest(ArchiveBase):
    def test_clean_archive_keeps_branches_and_docs(self):
        self.commit(self.nb, "work")
        head = self.git_out("rev-parse", "HEAD", cwd=self.nb)
        (self.nb / "build.log").write_text("ignored")
        (self.sources / "nix-base" / ".git" / "info" / "exclude").write_text("*.log\n")
        data = self.ok("archive", "a")
        self.assertEqual(data["state"], "archived")
        self.assertFalse(self.nb.exists())
        self.assertFalse(self.ha.exists())
        self.assertTrue((self.threads / "a" / "HANDOFF.md").exists())
        source = self.sources / "nix-base"
        self.assertEqual(self.git_out("rev-parse", "threads/a/nix-base", cwd=source), head)
        self.assertEqual(self.git_out("rev-parse", "refs/threads/a/nix-base", cwd=source), head)
        manifest = thread.load("a")
        self.assertEqual(manifest["checkouts"][0]["archived_head"], head)
        self.assertIsNone(manifest["journal"])
        self.assertEqual(self.ok("list"), [])

    def test_dry_run_changes_nothing(self):
        plan = self.ok("archive", "a", "--dry-run")
        self.assertFalse(plan["blocked"])
        self.assertEqual({c["action"] for c in plan["checkouts"]}, {"remove"})
        self.assertTrue(self.nb.exists())
        self.assertEqual(thread.load("a")["state"], "active")

    def test_all_or_nothing(self):
        (self.nb / "README").write_text("changed")
        (self.ha / "new.txt").write_text("new")
        result = self.err("blocked", "archive", "a")
        self.assertIn("1 changed file not committed", self.blockers(result, "nix-base"))
        self.assertIn(
            "1 new file not committed", self.blockers(result, "herdr-app")
        )
        self.assertTrue(self.nb.exists() and self.ha.exists())
        self.assertEqual(thread.load("a")["state"], "active")

    def test_running_program_blocks(self):
        proc = subprocess.Popen(["sleep", "30"], cwd=self.nb)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        result = self.err("blocked", "archive", "a")
        self.assertTrue(any("in use by" in b and f"({proc.pid})" in b for b in self.blockers(result, "nix-base")))

    def test_follows_another_branch(self):
        sh("git", "switch", "-q", "-c", "feat/side", cwd=self.nb)
        self.commit(self.nb, "side")
        self.assertEqual(self.ok("archive", "a")["checkouts"][0]["branch"], "feat/side")
        record = thread.load("a")["checkouts"][0]
        self.assertEqual(record["branch"], "feat/side")
        self.assertNotIn("made", record)
        self.ok("restore", "a")
        self.assertEqual(self.git_out("branch", "--show-current", cwd=self.nb), "feat/side")
        self.assertTrue((self.nb / "side").exists())

    def test_left_behind_commits_warn(self):
        self.commit(self.nb, "left")
        sh("git", "switch", "-q", "-c", "feat/side", "main", cwd=self.nb)
        warnings = self.ok("archive", "a", "--dry-run")["checkouts"][0]["warnings"]
        self.assertTrue(any("threads/a/nix-base has 1 commit that feat/side doesn't" in w for w in warnings), warnings)

    def test_detached_blocks(self):
        sh("git", "switch", "-q", "--detach", cwd=self.nb)
        self.blocked("not on a branch")

    def test_restore_unfinished_archive_on_other_branches(self):
        for path in (self.nb, self.ha):
            sh("git", "switch", "-q", "-c", "feat/side", cwd=path)
        self.interrupted(self.ha, lambda: None)
        self.ok("restore", "a")
        for path in (self.nb, self.ha):
            self.assertEqual(self.git_out("branch", "--show-current", cwd=path), "feat/side")

    def test_unpushed_commits_only_warn(self):
        plan = self.ok("archive", "a", "--dry-run")
        warnings = next(c for c in plan["checkouts"] if c["key"] == "nix-base")["warnings"]
        self.assertEqual(warnings, ["1 commit only on this machine"])

    def test_missing_summary_only_warns(self):
        summary = self.threads / "a" / "SUMMARY.md"
        summary.touch()
        plan = self.ok("archive", "a", "--dry-run")
        self.assertFalse(plan["blocked"])
        self.assertIn("no SUMMARY.md", plan["warnings"][0])
        self.assertIn("\n! no SUMMARY.md", thread.human("archive", plan))
        self.assertEqual(self.ok("archive", "a")["state"], "archived")

    def test_summary_kept(self):
        summary = self.threads / "a" / "SUMMARY.md"
        summary.write_text("done")
        self.assertEqual(self.ok("archive", "a", "--dry-run")["warnings"], [])
        self.ok("archive", "a")
        self.assertEqual(summary.read_text(), "done")

    def test_archive_twice(self):
        self.ok("archive", "a")
        self.assertFalse(self.ok("archive", "a")["archived"])

    def test_resumes_after_crash(self):
        manifest = thread.load("a")
        manifest["state"] = "archiving"
        manifest["journal"] = {"op": "archive", "started_at": "then"}
        thread.save(manifest)
        sh("git", "worktree", "remove", str(self.nb), cwd=self.sources / "nix-base")
        self.assertEqual(self.ok("list")[0]["journal"]["op"], "archive")
        self.ok("archive", "a")
        manifest = thread.load("a")
        self.assertEqual(manifest["state"], "archived")
        self.assertIn("archived_head", manifest["checkouts"][0])
        self.assertFalse(self.ha.exists())

    def test_restore(self):
        self.commit(self.nb, "work")
        self.ok("archive", "a")
        data = self.ok("restore", "a")
        self.assertEqual(data["state"], "active")
        self.assertTrue((self.nb / "work").exists())
        self.assertEqual(self.git_out("branch", "--show-current", cwd=self.ha), "threads/a/herdr-app")
        self.err("conflict", "restore", "a")

    def test_restore_reports_moved_branch(self):
        self.ok("archive", "a")
        other = self.home / "elsewhere"
        sh("git", "worktree", "add", "-q", str(other), "threads/a/nix-base", cwd=self.sources / "nix-base")
        self.commit(other, "later")
        result = self.err("blocked", "restore", "a")
        self.assertTrue(self.blockers(result, "nix-base")[0].startswith("threads/a/nix-base is checked out at"))
        sh("git", "worktree", "remove", str(other), cwd=self.sources / "nix-base")
        data = self.ok("restore", "a")
        drift = next(c for c in data["checkouts"] if c["key"] == "nix-base")["drift"]
        self.assertEqual(drift, {"ahead": 1, "behind": 0})
        self.assertTrue((self.nb / "later").exists())

    def test_restore_recreates_deleted_branch(self):
        self.commit(self.nb, "work")
        self.ok("archive", "a")
        sh("git", "branch", "-q", "-D", "threads/a/nix-base", cwd=self.sources / "nix-base")
        data = self.ok("restore", "a")
        action = next(c for c in data["checkouts"] if c["key"] == "nix-base")["action"]
        self.assertEqual(action, "restored from archive")
        self.assertTrue((self.nb / "work").exists())

    def test_restore_blocked_by_existing_folder(self):
        self.ok("archive", "a")
        self.nb.mkdir()
        result = self.err("blocked", "restore", "a")
        self.assertIn(f"{self.nb} already exists; move it away", self.blockers(result, "nix-base"))
        self.assertFalse(self.ha.exists())

    def blocked(self, text, key="nix-base", command=("archive", "a")):
        result = self.err("blocked", *command)
        self.assertTrue(any(text in b for b in self.blockers(result, key)), result)
        return result

    def interrupted(self, path, break_it):
        """Archive with git stopping partway through removing path."""
        real = thread.git

        def fake(*args, **kwargs):
            if "remove" in args and str(path) in args:
                break_it()
                raise thread.ThreadError("git_failed", "killed")
            return real(*args, **kwargs)

        with mock.patch.object(thread, "git", fake):
            self.err("git_failed", "archive", "a")

    def test_renamed_worktree_blocks(self):
        (self.nb / "work.txt").write_text("wip")
        moved = self.nb.with_name("old")
        self.nb.rename(moved)
        self.blocked("move it back")
        self.blocked("doesn't track", key="old")
        self.assertIn("work.txt", self.git_out("status", "--short", cwd=moved))

    def test_restore_from_unfinished_archive(self):
        self.commit(self.nb, "work")
        before = self.ok("host")["generation"]
        self.interrupted(self.ha, lambda: None)
        self.assertGreater(self.ok("host")["generation"], before)
        self.assertFalse(self.nb.exists())
        self.assertEqual(self.ok("list")[0]["state"], "archiving")
        self.ok("restore", "a")
        self.assertTrue((self.nb / "work").exists())
        manifest = thread.load("a")
        self.assertEqual((manifest["state"], manifest["journal"]), ("active", None))
        self.assertNotIn("archived_head", manifest["checkouts"][0])
        self.ok("archive", "a")

    def test_finishes_half_removed_worktree(self):
        self.interrupted(self.nb, lambda: (self.nb / "README").unlink())
        self.ok("archive", "a")
        self.assertFalse(self.nb.exists())

    def test_half_removed_with_new_file_blocks(self):
        self.interrupted(self.nb, lambda: (self.nb / "README").unlink())
        (self.nb / "new").write_text("mine")
        self.blocked("1 new file not committed")
        self.assertTrue((self.nb / "new").exists())

    def test_half_removed_without_git_file(self):
        self.interrupted(self.nb, lambda: (self.nb / ".git").unlink())
        self.blocked("its removal was interrupted")
        self.assertTrue((self.nb / "README").exists())

    def test_deleted_file_in_active_thread_blocks(self):
        (self.nb / "README").unlink()
        self.blocked("1 changed file not committed")

    def test_hidden_changes_block(self):
        for flag in ("--skip-worktree", "--assume-unchanged"):
            sh("git", "update-index", flag, "README", cwd=self.nb)
            self.ok("archive", "a", "--dry-run")
            (self.nb / "README").write_text("mine")
            self.blocked("told to ignore (skip-worktree or assume-unchanged): README")
            (self.nb / "README").write_text("nix-base")
            sh("git", "update-index", "--no-skip-worktree", "--no-assume-unchanged", "README", cwd=self.nb)

    def test_ignored_files_warn_and_ignored_repos_block(self):
        (self.sources / "nix-base" / ".git" / "info" / "exclude").write_text(".env\nvendor/\n")
        (self.nb / ".env").write_text("secret")
        plan = self.ok("archive", "a", "--dry-run")
        self.assertIn("1 ignored item will be deleted: .env", plan["checkouts"][0]["warnings"])
        (self.nb / "vendor").mkdir()
        sh("git", "init", "-q", cwd=self.nb / "vendor")
        self.blocked("has other git repos inside: vendor/")

    def test_submodules(self):
        head = self.git_out("rev-parse", "HEAD", cwd=self.ha)
        sh("git", "update-index", "--add", "--cacheinfo", f"160000,{head},sub", cwd=self.nb)
        sh("git", "commit", "-q", "-m", "sub", cwd=self.nb)
        (self.nb / "sub").mkdir(exist_ok=True)
        (self.nb / "sub" / "x").write_text("x")
        self.blocked("has submodules checked out")
        (self.nb / "sub" / "x").unlink()
        self.ok("archive", "a")
        self.assertFalse(self.nb.exists())

    def test_file_written_meanwhile_is_kept(self):
        for source in ("nix-base", "herdr-app"):
            sh("git", "config", "status.showUntrackedFiles", "no", cwd=self.sources / source)
        real = thread.git

        def fake(*args, **kwargs):
            if "remove" in args:
                (self.ha / "late").write_text("late")
                if str(self.nb) in args:
                    (self.nb / "late").write_text("late")
            return real(*args, **kwargs)

        with mock.patch.object(thread, "git", fake):
            self.err("git_failed", "archive", "a")
        self.assertTrue((self.nb / "late").exists())
        (self.nb / "late").unlink()
        self.blocked("1 new file not committed", key="herdr-app")
        self.assertTrue((self.ha / "late").exists())


class DeleteTest(ArchiveBase):
    def ref(self, ref):
        return self.git_out("rev-parse", "-q", "--verify", ref, cwd=self.sources / "nix-base")

    def test_only_archived(self):
        self.err("conflict", "delete", "a", "--yes")

    def test_moves_folder_to_trash_and_keeps_branches(self):
        self.ok("archive", "a")
        plan = self.ok("delete", "a", "--dry-run")
        self.assertTrue((self.threads / "a").exists())
        data = self.ok("delete", "a", "--yes")
        self.assertEqual(data["state"], "deleted")
        self.assertFalse((self.threads / "a").exists())
        trash = Path(data["trash"])
        self.assertEqual(trash.parent, self.threads / ".trash")
        self.assertEqual(plan["trash"].rsplit("-", 2)[0], data["trash"].rsplit("-", 2)[0])
        self.assertTrue((trash / "HANDOFF.md").exists())
        self.assertTrue(self.ref("refs/heads/threads/a/nix-base"))
        self.assertEqual(self.ok("list", "--include-archived"), [])
        self.ok("new", "--title", "A")

    def test_needs_yes_without_terminal(self):
        self.ok("archive", "a")
        with mock.patch.object(thread.sys.stdin, "isatty", return_value=False):
            self.err("invalid", "delete", "a")
        self.assertTrue((self.threads / "a").exists())

    def test_refs_blocked_by_local_commits(self):
        self.ok("archive", "a")
        result = self.err("blocked", "delete", "a", "--refs", "--yes")
        self.assertIn("only on this machine", self.blockers(result, "nix-base")[0])
        self.assertTrue((self.threads / "a").exists())

    def test_refs_blocked_by_archive_ref_alone(self):
        self.ok("archive", "a")
        sh("git", "branch", "-q", "-D", "threads/a/nix-base", cwd=self.sources / "nix-base")
        result = self.err("blocked", "delete", "a", "--refs", "--yes")
        self.assertIn("the archived copy", self.blockers(result, "nix-base")[0])
        self.assertTrue(self.ref("refs/threads/a/nix-base"))

    def test_untracked_checkout_blocks(self):
        self.ok("archive", "a")
        (self.threads / "a" / "clone").mkdir()
        sh("git", "init", "-q", cwd=self.threads / "a" / "clone")
        self.err("blocked", "delete", "a", "--yes")

    def test_prompt_keeps_stdout_clean(self):
        self.ok("archive", "a")
        for answer, code in (("", "cancelled"), ("n\n", "cancelled")):
            stdin = io.StringIO(answer)
            stdin.isatty = lambda: True
            stderr = io.StringIO()
            stderr.isatty = lambda: True
            with mock.patch.object(thread.sys, "stdin", stdin), mock.patch.object(thread.sys, "stderr", stderr):
                self.err(code, "delete", "a")
            self.assertIn("Delete a? [y/N]", stderr.getvalue())

    def test_reused_name_keeps_old_commits(self):
        self.commit(self.nb, "old")
        self.ok("archive", "a")
        self.ok("delete", "a", "--yes")
        self.ok("new", "--title", "A")
        self.err("conflict", "add", "nix-base", "--thread", "a")
        sh("git", "branch", "-q", "-D", "threads/a/nix-base", cwd=self.sources / "nix-base")
        self.err("conflict", "add", "nix-base", "--thread", "a")
        path = Path(self.ok("add", "nix-base", "--thread", "a", "--base", "refs/threads/a/nix-base")["path"])
        self.assertTrue((path / "old").exists())
        # A leftover branch with nothing of its own starts from the base again.
        self.commit(self.sources / "herdr-app", "newer")
        path = Path(self.ok("add", "herdr-app", "--thread", "a")["path"])
        self.assertTrue((path / "newer").exists())

    def test_refs_deletes_pushed_branches(self):
        for name in ("nix-base", "herdr-app"):
            source = self.sources / name
            remote = self.home / f"{name}.git"
            sh("git", "init", "-q", "--bare", str(remote), cwd=self.home)
            sh("git", "remote", "add", "origin", str(remote), cwd=source)
            sh("git", "push", "-q", "origin", f"threads/a/{name}", cwd=source)
        self.ok("archive", "a")
        data = self.ok("delete", "a", "--refs", "--yes")
        refs = next(c for c in data["checkouts"] if c["key"] == "nix-base")["refs"]
        self.assertEqual(refs, ["refs/heads/threads/a/nix-base", "refs/threads/a/nix-base"])
        self.assertFalse(self.ref("refs/heads/threads/a/nix-base"))
        self.assertFalse(self.ref("refs/threads/a/nix-base"))
        self.assertTrue(self.ref("refs/remotes/origin/threads/a/nix-base"))

    def delete_refs(self):
        self.ok("archive", "a")
        for name in ("nix-base", "herdr-app"):
            source = self.sources / name
            remote = self.home / f"{name}.git"
            sh("git", "init", "-q", "--bare", str(remote), cwd=self.home)
            sh("git", "remote", "add", "origin", str(remote), cwd=source)
            sh("git", "push", "-q", "--all", "origin", cwd=source)
        return self.ok("delete", "a", "--refs", "--yes")

    def test_refs_keeps_branches_it_did_not_make(self):
        sh("git", "switch", "-q", "-c", "someones-pr", cwd=self.nb)
        data = self.delete_refs()
        self.assertTrue(self.ref("refs/heads/someones-pr"))
        self.assertFalse(self.ref("refs/heads/threads/a/nix-base"))
        self.assertIn("nix-base branch someones-pr (not made by this thread)", data["untouched"])

    def test_refs_deletes_a_renamed_branch(self):
        for name in ("feat/first", "feat/second"):
            sh("git", "branch", "-m", name, cwd=self.nb)
        self.delete_refs()
        self.assertFalse(self.ref("refs/heads/feat/second"))

    def test_lookalike_of_a_deleted_branch_is_kept(self):
        sh("git", "switch", "-q", "-c", "mine", cwd=self.nb)
        sh("git", "branch", "-q", "-D", "threads/a/nix-base", cwd=self.nb)
        self.delete_refs()
        self.assertTrue(self.ref("refs/heads/mine"))

    def test_leftover_worktree_blocks(self):
        self.ok("archive", "a")
        self.nb.mkdir()
        self.err("blocked", "delete", "a", "--yes")

    def test_symlinked_root_refused(self):
        self.ok("archive", "a")
        real = self.home / "real"
        os.rename(self.threads / "a", real)
        os.symlink(real, self.threads / "a")
        self.err("invalid", "delete", "a", "--yes")
        self.assertTrue(real.exists())



class SkillTest(Base):
    def setUp(self):
        super().setUp()
        self.claude = self.home / ".claude/skills/thread/SKILL.md"
        self.codex = self.home / ".codex/skills/thread/SKILL.md"

    def states(self, *argv):
        return {i["agent"]: i["state"] for i in self.ok("skill", *argv)["skills"]}

    def test_install_update_remove(self):
        self.err("not_found", "skill", "install")
        (self.home / ".claude").mkdir()
        self.assertEqual(self.states("install"), {"claude": "installed"})
        self.assertEqual(self.states("install"), {"claude": "current"})
        self.assertTrue(self.claude.read_text().startswith("---\nname: thread\n"))
        with mock.patch.object(thread, "SKILL", thread.SKILL + "\nmore\n"):
            self.assertEqual(self.states("install"), {"claude": "updated"})
        self.assertEqual(self.states("install", "codex"), {"codex": "installed"})
        self.assertEqual(self.states("uninstall"), {"claude": "removed", "codex": "removed"})
        self.assertFalse(self.claude.parent.exists())
        self.assertEqual(self.states("uninstall"), {"claude": "missing", "codex": "missing"})

    def test_hand_changes_are_kept(self):
        (self.home / ".claude").mkdir()
        (self.home / ".codex").mkdir()
        self.states("install", "codex")
        self.codex.write_text(self.codex.read_text().replace("# Threads", "# My threads"))
        self.err("conflict", "skill", "install")
        self.assertFalse(self.claude.exists())
        self.err("conflict", "skill", "uninstall", "codex")
        self.assertEqual(self.states("install", "--force"), {"claude": "installed", "codex": "updated"})

    def test_link_refused(self):
        real = self.home / "store"
        real.mkdir()
        (self.home / ".claude/skills").mkdir(parents=True)
        os.symlink(real, self.claude.parent)
        self.err("conflict", "skill", "install", "--force")
        self.assertEqual(list(real.iterdir()), [])

    def test_linked_skills_folder_refused(self):
        real = self.home / "dotfiles"
        real.mkdir()
        self.claude.parents[2].mkdir()
        self.claude.parents[1].symlink_to(real)
        self.err("conflict", "skill", "install", "claude")
        self.assertEqual(list(real.iterdir()), [])

    def test_one_failure_is_reported_per_agent(self):
        self.claude.parents[2].mkdir()
        self.codex.parents[2].mkdir()
        self.codex.parents[1].write_text("in the way")
        result = self.err("failed", "skill", "install")
        states = {i["agent"]: i["state"] for i in result["error"]["details"]["skills"]}
        self.assertEqual(states, {"claude": "installed", "codex": "failed"})

    def test_status_changes_nothing(self):
        (self.home / ".claude").mkdir()
        self.assertEqual(self.states("status"), {"claude": "missing"})
        self.assertFalse(self.claude.exists())
        self.states("install")
        self.assertEqual(self.states("status"), {"claude": "current"})
        self.claude.write_text("mine")
        self.assertEqual(self.states("status"), {"claude": "edited"})

    def test_prints_plain_skill(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as done:
            thread.main(["--skill"])
        self.assertEqual((out.getvalue(), done.exception.code), (thread.SKILL, 0))

    def test_commands_in_skill_exist(self):
        for name in set(re.findall(r"`thread ([a-z]+)", thread.SKILL)):
            self.assertIn(name, thread.COMMANDS)


if __name__ == "__main__":
    unittest.main()
