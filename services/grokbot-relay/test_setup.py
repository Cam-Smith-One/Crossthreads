"""Regression tests for private relay configuration. No credentials or network required."""
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

helper = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/grok-bot.py"))


@unittest.skipUnless(os.name == "posix", "Private setup uses POSIX file modes")
class SetupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name) / "relay"
        self.cfg = dict(origin="https://relay.example.test", bot="reviewer",
                        webhook="https://routine.example.test/a?code=test",
                        key="fixture-key", desktop="A" * 43, port=8787)

    def test_private_storage_and_explicit_replacement(self):
        helper["save_config"](self.directory, self.cfg, False)
        self.assertEqual(0o700, self.directory.stat().st_mode & 0o777)
        target = self.directory / "relay.json"
        self.assertEqual(0o600, target.stat().st_mode & 0o777)
        with self.assertRaises(FileExistsError):
            helper["save_config"](self.directory, dict(self.cfg, key="next"), False)
        self.assertEqual(self.cfg, helper["read_config"](self.directory))
        rotated = dict(self.cfg, key="next")
        helper["save_config"](self.directory, rotated, True)
        self.assertEqual(rotated, helper["read_config"](self.directory))
        target.chmod(0o644)
        with self.assertRaises(ValueError):
            helper["read_config"](self.directory)

    def test_rejects_symlinks_and_malformed_secrets(self):
        self.directory.mkdir(mode=0o700)
        (self.directory / "relay.json").symlink_to(self.directory.parent / "other")
        with self.assertRaises(OSError):
            helper["read_config"](self.directory)
        for field, value in (("origin", "https://user:secret@host"), ("key", "x\ny"), ("webhook", "http://remote.test")):
            with self.assertRaises(ValueError) as result:
                helper["validate"](dict(self.cfg, **{field: value}))
            self.assertNotIn(value, str(result.exception))

    def test_local_test_environment_ignores_inherited_proxy_and_relay_keys(self):
        with patch.dict(os.environ, {"NODE_OPTIONS": "--require unknown", "HTTPS_PROXY": "http://unused",
                                     "RELAY_DESKTOP_KEY": "fixture", "RELAY_BOTS_JSON": "fixture"}):
            self.assertFalse({"NODE_OPTIONS", "HTTPS_PROXY", "RELAY_DESKTOP_KEY", "RELAY_BOTS_JSON"}
                             .intersection(helper["node_environment"]()))


if __name__ == "__main__":
    unittest.main()
