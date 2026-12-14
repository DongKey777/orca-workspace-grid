import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

if __package__:
    from . import release
else:
    import release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for name in release.REQUIRED:
            self.write(name, "example")
        self.write("empty.workspace-grid", '{"version":1,"slots":[null,null,null],"splits":{}}')
        self.write("orca-plugin.json", json.dumps({
            "version": "1.0.2", "id": "workspace-grid", "main": "worker/entry.mjs",
        }))

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(data, encoding="utf-8")
        return path

    def test_reproducible_archive_and_checksum(self):
        self.write("docs/intro.md", "처음 시작하기")
        self.write("worker/extra.mjs", "export const answer=42")
        for name in [".orca/secret", ".env", "tools/foo.py", "node_modules/lib.ts",
                     "backup.workspace-grid", "STREAM-NOTICES.txt"]:
            self.write(name, "never shipped")
        check = release.build(self.root, check=True)
        self.assertFalse((self.root / "dist").exists())
        self.assertEqual(release.build(self.root), check)
        path = self.root / "dist/Workspace-Grid-Plugin-1.0.2.zip"
        first = path.read_bytes()
        (self.root / "editor/main.ts").touch()
        self.assertEqual(release.build(self.root), check)
        self.assertEqual(first, path.read_bytes())
        self.assertEqual(check, hashlib.sha256(first).hexdigest() + "  " + path.name + "\n")
        self.assertEqual(Path(str(path) + ".sha256").read_text(), check)
        with zipfile.ZipFile(path) as files:
            self.assertEqual(files.namelist(), sorted(release.REQUIRED | {"worker/extra.mjs", "docs/intro.md"}))
            self.assertIn("SECURITY.md", files.namelist())
            self.assertNotIn("STREAM-NOTICES.txt", files.namelist())
            self.assertIn("STREAMING.md", files.namelist())
            self.assertEqual(files.getinfo("worker/entry.mjs").compress_type, zipfile.ZIP_DEFLATED)
            self.assertIsNone(files.testzip())

    def test_invalid_name_template_or_missing_source(self):
        for name, contents in [
            ("orca-plugin.json", '{"id":"workspace-grid","version":"../../outside","main":"worker/entry.mjs"}'),
            ("orca-plugin.json", '{"id":"workspace-grid","version":"1.0.2","main":"worker/extra.mjs"}'),
            ("empty.workspace-grid", '{"version":1,"slots":["sample_id"],"splits":{}}'),
            ("worker/main.mjs", None),
            ("SECURITY.md", None),
        ]:
            with self.subTest(name=name):
                path = self.root / name
                before = path.read_bytes()
                if contents is None:
                    path.unlink()
                else:
                    path.write_text(contents)
                with self.assertRaises(ValueError):
                    release.build(self.root)
                path.write_bytes(before)

    def test_reject_retired_modules_even_without_a_git_index(self):
        for module in [
            "auto-pair", "mac-pair", "stream", "stream-client", "stream-runtime",
            "stream-text", "live-append", "welcome",
        ]:
            with self.subTest(module=module):
                path = self.write(f"worker/{module}.mjs", "export const stale = true")
                with self.assertRaises(ValueError):
                    release.build(self.root)
                path.unlink()
        self.assertFalse((self.root / "dist").exists())

    def test_reject_automation_and_undisclosed_private_methods(self):
        for name, code in [
            ("worker/main.mjs", 'execFile("/usr/bin/osascript", args)'),
            ("worker/entry.mjs", "AXUIElementCreateApplication(pid)"),
            ("editor/main.ts", 'request("grid.stream", input)'),
            ("worker/entry.mjs", 'connect("orca://pair?" + query)'),
            ("worker/main.mjs", 'persist("grid-local-v1:" + token)'),
            ("worker/local.mjs", 'call("agentSession.mutate")'),
            ("worker/entry.mjs", "call('agentSessionAttachment.upload')"),
            ("worker/main.mjs", "call(`files.write`)"),
            ("worker/entry.mjs", 'call("session.tabs.change")'),
            ("worker/entry.mjs", 'call("pairing.grant")'),
        ]:
            with self.subTest(name=name, code=code):
                self.write(name, code)
                with self.assertRaises(ValueError):
                    release.build(self.root)
                self.write(name, "example")
        self.assertFalse((self.root / "dist").exists())

    def test_disclosed_reads_and_negative_test_fixtures_are_allowed(self):
        self.write("worker/local.mjs", json.dumps([
            "agentSession.history", "agentSession.item", "agentSession.find",
            "agentSessionAttachment.read", "agentSessionAttachment.readTextChunk", "files.readChatImage",
        ]))
        self.write("worker/main.mjs", 'await orca.secrets.delete("local-chat-v1")')
        self.write("worker/local.test.mjs", 'assertDenied("agentSession.mutate")')
        release.build(self.root, check=True)

    def test_symlink_refusal(self):
        for source in ["worker/outside.mjs", "docs", "dist"]:
            with self.subTest(source=source):
                link = self.root / source
                link.symlink_to(self.root / "README.md" if source.endswith(".mjs") else self.root / "worker")
                with self.assertRaises(ValueError):
                    release.build(self.root)
                link.unlink()

    def test_leaks_fail_without_printing_the_value(self):
        for content in [
            "/Users" + "/sampleperson/Desktop",
            "C:" + "\\Users\\sampleperson\\notes",
            "sk-" + "q" * 44,
            "orca://pair?code=" + "d" * 36,
            "Bearer " + "T" * 32,
            "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
            "https://" + "name:password@host.invalid",
        ]:
            self.write("worker/extra.mjs", content)
            with self.assertRaises(ValueError) as rejected:
                release.build(self.root)
            self.assertNotIn(content, str(rejected.exception))
        self.assertFalse((self.root / "dist").exists())

    def test_reject_leak_in_staged_version_even_when_worktree_changed(self):
        (self.root / ".git").mkdir()
        self.write("tools/local.py", "safe")
        index = b"100644 " + b"a" * 40 + b" 0\ttools/local.py\0"
        with patch.object(release.subprocess, "check_output", side_effect=[index, b"sk-" + b"t" * 44]):
            with self.assertRaisesRegex(ValueError, "credential"):
                release.build(self.root, check=True)

    def test_reject_ignored_private_files_forced_into_index(self):
        (self.root / ".git").mkdir()
        self.write(".orca/private.json", "{}")
        index = b"100644 " + b"f" * 40 + b" 0\t.orca/private.json\0"
        with patch.object(release.subprocess, "check_output", return_value=index):
            with self.assertRaisesRegex(ValueError, "Private"):
                release.build(self.root, check=True)

    def test_realistic_fixtures_are_not_credentials(self):
        release.check_file("worker/example.test.mjs", b"/home" + b"/test/example /Users" + b"/example/fixture")
        release.check_file("worker/example.test.mjs", b"orca://pair?code=" + b"$" + b"{token}")
        release.check_file("worker/auth.mjs", b"authToken: target.authToken")


if __name__ == "__main__":
    unittest.main()
