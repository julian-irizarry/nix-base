import contextlib
import io
import json
import os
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


class ThreadTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
