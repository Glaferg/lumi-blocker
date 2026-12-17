"""Sandbox tests for Lumi Tab Guard. Never touches the real /etc/hosts or LaunchDaemons."""
import json
import os
import shutil
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "bin"))
import guard_lib as G  # noqa: E402


class Clock:
    def __init__(self, t=1_700_000_000.0):
        self.t = t
    def __call__(self):
        return self.t
    def advance(self, s):
        self.t += s


class Sandbox(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.clock = Clock()
        self.launches = []
        self.events = []
        # Minimal filesystem
        for d in ("etc", "Library/LaunchDaemons",
                  "Library/Application Support/Mozilla/NativeMessagingHosts",
                  "Library/Application Support/LumiTabBridge",
                  "Library/Application Support/LumiTabBridgeBackup",
                  "Users/gabriel/Library/Application Support/Mozilla/NativeMessagingHosts",
                  "Users/gabriel/Library/Application Support/Firefox/Profiles/omq3rf4f.default-release/extensions",
                  "Users/gabriel/.firefox-ctl"):
            os.makedirs(os.path.join(self.root, d), exist_ok=True)
        # hosts
        with open(os.path.join(self.root, "etc", "hosts"), "w") as f:
            f.write("##\n# Host Database\n##\n127.0.0.1\tlocalhost\n::1\tlocalhost\n")
        # watch sites
        with open(os.path.join(self.root, "Users/gabriel/.firefox-ctl/watch-sites.txt"), "w") as f:
            f.write("reddit.com\n9gag.com\n!music.youtube.com\npepperdine.edu\n")  # pepperdine must never block
        # profiles.ini + extensions.json (enabled)
        prof = os.path.join(self.root, "Users/gabriel/Library/Application Support/Firefox")
        with open(os.path.join(prof, "profiles.ini"), "w") as f:
            f.write("[InstallX]\nDefault=Profiles/omq3rf4f.default-release\nLocked=1\n")
        ej = os.path.join(prof, "Profiles/omq3rf4f.default-release/extensions.json")
        json.dump({"addons": [{"id": "firefox-ctl@gabriel.local", "active": True,
                                "userDisabled": False, "appDisabled": False}]}, open(ej, "w"))
        self.cfg = G.Config(root=self.root, user="gabriel",
                            now=self.clock, run=self._run, notify=self.events.append)
        self._seed_install()

    def tearDown(self):
        self.tmp.cleanup()

    def _run(self, argv):
        self.launches.append(list(argv))
        return 0

    def _seed_install(self):
        """Pretend install.sh already ran (files in support + backup)."""
        for tree in (self.cfg.support, self.cfg.backup):
            os.makedirs(os.path.join(tree, "bin"), exist_ok=True)
            os.makedirs(os.path.join(tree, "host"), exist_ok=True)
            os.makedirs(os.path.join(tree, "plists"), exist_ok=True)
            for rel, body in (("firefox-ctl-signed.xpi", b"xpi"),
                              ("host/firefox_ctl_host.py", b"# host\n"),
                              ("host.sh", "#!/bin/sh\n"),
                              ("waiting.html", G.WAITING_HTML),
                              ("firefox_ctl.json", json.dumps({"path": self.cfg.host_sh,
                                                              "allowed_extensions": ["firefox-ctl@gabriel.local"]})),
                              ("plists/com.gabriel.lumi-tab-guard.plist", "<plist/>"),
                              ("plists/com.gabriel.lumi-tab-guard-backup.plist", "<plist/>")):
                p = os.path.join(tree, rel)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                mode = "wb" if isinstance(body, bytes) else "w"
                open(p, mode).write(body)
        # Live LaunchDaemons + NMH
        for name in ("com.gabriel.lumi-tab-guard", "com.gabriel.lumi-tab-guard-backup"):
            shutil.copy(os.path.join(self.cfg.support, "plists", name + ".plist"),
                        os.path.join(self.cfg.daemons, name + ".plist"))
        shutil.copy(os.path.join(self.cfg.support, "firefox_ctl.json"),
                    os.path.join(self.cfg.nmh_sys, "firefox_ctl.json"))
        G.ensure_dir(self.cfg.state_dir, 0o700)
        # backup has no live state
        shutil.rmtree(os.path.join(self.cfg.backup, "state"), ignore_errors=True)

    # ---------- uninstall queue ----------
    def test_uninstall_waits_15_min_and_cannot_shorten(self):
        r1 = G.request_uninstall(self.cfg, via="user")
        self.assertEqual(r1["dueAt"] - r1["requestedAt"], G.UNINSTALL_WAIT_S)
        self.clock.advance(60)
        r2 = G.request_uninstall(self.cfg, via="sudo")          # sudo joins same queue
        self.assertEqual(r2["dueAt"], r1["dueAt"])              # NOT reset
        self.assertEqual(r2["pings"], 2)
        self.assertEqual(r2["via"], "user")                     # original via kept
        st = G.uninstall_status(self.cfg)
        self.assertTrue(st["pending"] and not st["ready"])
        self.assertEqual(st["secondsLeft"], G.UNINSTALL_WAIT_S - 60)
        self.assertFalse(G.cancel_uninstall_not_allowed(self.cfg)["ok"])
        # Not due yet: tick does not remove
        G.tick_guard(self.cfg)
        self.assertTrue(os.path.isdir(self.cfg.support))
        # Advance to due
        self.clock.advance(G.UNINSTALL_WAIT_S)
        out = G.tick_guard(self.cfg)
        self.assertTrue(out.get("removed") or not os.path.isdir(self.cfg.support))
        self.assertFalse(os.path.isdir(self.cfg.support))
        self.assertFalse(os.path.isdir(self.cfg.backup))
        self.assertFalse(os.path.exists(os.path.join(self.cfg.daemons, "com.gabriel.lumi-tab-guard.plist")))
        # Message has no countdown / no harsh words
        msg = G.waiting_message_text().lower()
        for w in ("minute", "second", "countdown", "lock", "override", "recalibrat", "protocol", "warning"):
            self.assertNotIn(w, msg)
        self.assertIn("breath", msg)
        self.assertIn("water", msg)

    def test_sudo_request_also_waits(self):
        r = G.request_uninstall(self.cfg, via="sudo")
        self.assertEqual(r["dueAt"] - r["requestedAt"], G.UNINSTALL_WAIT_S)
        self.clock.advance(G.UNINSTALL_WAIT_S - 1)
        self.assertFalse(G.uninstall_status(self.cfg)["ready"])
        G.tick_guard(self.cfg)
        self.assertTrue(os.path.isdir(self.cfg.support))

    # ---------- hosts block safety ----------
    def test_hosts_block_skips_school_and_localhost_and_auto_clears(self):
        sites = G.load_watch_sites(self.cfg.watch_sites)
        self.assertIn("reddit.com", sites)
        self.assertNotIn("pepperdine.edu", sites)               # filtered
        self.assertTrue(G.apply_hosts_block(self.cfg, sites + ["pepperdine.edu", "localhost", "mail.google.com"]))
        text = open(self.cfg.hosts).read()
        self.assertIn(G.MARK_BEGIN, text)
        self.assertIn("127.0.0.1\treddit.com\n", text)
        self.assertNotIn("pepperdine.edu", text.split(G.MARK_BEGIN)[1])
        self.assertNotIn("mail.google.com", text.split(G.MARK_BEGIN)[1])
        # localhost lines from the original file remain
        self.assertIn("127.0.0.1\tlocalhost", text.split(G.MARK_BEGIN)[0])
        # Auto-clear after 60 minutes
        self.clock.advance(G.HOSTS_BLOCK_S - 1)
        G.tick_guard(self.cfg)
        self.assertIn(G.MARK_BEGIN, open(self.cfg.hosts).read())
        self.clock.advance(2)
        G.tick_guard(self.cfg)
        self.assertNotIn(G.MARK_BEGIN, open(self.cfg.hosts).read())
        self.assertIn("127.0.0.1\tlocalhost", open(self.cfg.hosts).read())

    def test_hosts_refuses_broken_file(self):
        open(self.cfg.hosts, "w").write("this is not a hosts file\n")
        self.assertFalse(G.apply_hosts_block(self.cfg, ["reddit.com"]))
        self.assertEqual(open(self.cfg.hosts).read(), "this is not a hosts file\n")

    def test_never_block_list(self):
        for h in ("pepperdine.edu", "courses.pepperdine.edu", "mail.google.com", "arxiv.org",
                  "github.com", "localhost", "something.edu", "nasa.gov", "getcoldturkey.com"):
            self.assertTrue(G.is_never_block(h), h)
        for h in ("reddit.com", "9gag.com", "fimfiction.net"):
            self.assertFalse(G.is_never_block(h), h)

    # ---------- grace / false positives ----------
    def test_grace_during_firefox_restart(self):
        # Disable the extension (as during an update / restart)
        ej = os.path.join(self.cfg.home, "Library/Application Support/Firefox/Profiles/omq3rf4f.default-release/extensions.json")
        json.dump({"addons": []}, open(ej, "w"))
        for _ in range(G.FAILS_NEEDED):
            G.tick_guard(self.cfg)
            self.clock.advance(G.CHECK_EVERY_S)
        # Still inside grace: no hosts block
        self.assertNotIn(G.MARK_BEGIN, open(self.cfg.hosts).read())
        # Cross grace
        self.clock.advance(G.GRACE_S)
        # Need FAILS_NEEDED more consecutive after the window? should_intervene checks firstFailAt.
        # firstFailAt was set on the first fail; advancing past GRACE_S should fire on next tick.
        G.tick_guard(self.cfg)
        self.assertIn(G.MARK_BEGIN, open(self.cfg.hosts).read())
        # Restore extension → next healthy tick clears fails (block remains until hour is up)
        json.dump({"addons": [{"id": "firefox-ctl@gabriel.local", "active": True,
                                "userDisabled": False, "appDisabled": False}]}, open(ej, "w"))
        st = G.record_health(self.cfg, G.check_health(self.cfg))
        self.assertEqual(st["fails"], 0)

    def test_unknown_extension_state_is_not_unhealthy(self):
        # profiles.ini missing → extension=None
        os.unlink(self.cfg.profiles_ini)
        h = G.check_health(self.cfg)
        self.assertIsNone(h["extension"])
        self.assertFalse(G.is_unhealthy(h))

    # ---------- tamper + restore ----------
    def test_tamper_restores_from_backup_and_blocks(self):
        os.unlink(self.cfg.xpi)
        os.unlink(os.path.join(self.cfg.daemons, "com.gabriel.lumi-tab-guard.plist"))
        # Fail N times over grace
        for _ in range(G.FAILS_NEEDED):
            G.tick_guard(self.cfg)
            self.clock.advance(G.CHECK_EVERY_S)
        self.clock.advance(G.GRACE_S)
        G.tick_guard(self.cfg)
        self.assertTrue(os.path.exists(self.cfg.xpi))
        self.assertTrue(os.path.exists(os.path.join(self.cfg.daemons, "com.gabriel.lumi-tab-guard.plist")))
        self.assertIn(G.MARK_BEGIN, open(self.cfg.hosts).read())
        kinds = [e["kind"] for e in self.events]
        self.assertIn("tamper_response", kinds)
        self.assertIn("restored", kinds)

    def test_backup_watcher_restores_support_tree(self):
        shutil.rmtree(self.cfg.support)
        # Main guard can't run without its files; backup puts them back.
        out = G.tick_backup(self.cfg)
        self.assertTrue(os.path.isdir(self.cfg.support))
        self.assertTrue(os.path.exists(self.cfg.xpi))
        self.assertTrue(out["restored"])

    def test_backup_clears_stuck_hosts_when_main_gone(self):
        G.apply_hosts_block(self.cfg, ["reddit.com"])
        shutil.rmtree(self.cfg.support)
        # until-file lives in support/state — it's gone; marker remains in hosts.
        # Backup must clear the marker so networking isn't stuck.
        G.tick_backup(self.cfg)
        self.assertNotIn(G.MARK_BEGIN, open(self.cfg.hosts).read())
        self.assertIn("localhost", open(self.cfg.hosts).read())

    def test_deleting_guard_files_directly_gets_restored_by_backup(self):
        for p in (self.cfg.xpi, self.cfg.host_sh,
                  os.path.join(self.cfg.daemons, "com.gabriel.lumi-tab-guard.plist")):
            os.unlink(p)
        G.tick_backup(self.cfg)
        self.assertTrue(os.path.exists(self.cfg.xpi))
        self.assertTrue(os.path.exists(self.cfg.host_sh))
        self.assertTrue(os.path.exists(os.path.join(self.cfg.daemons, "com.gabriel.lumi-tab-guard.plist")))

    # ---------- uninstall pending suppresses new hosts blocks ----------
    def test_no_new_hosts_block_while_uninstall_pending(self):
        G.request_uninstall(self.cfg)
        os.unlink(self.cfg.xpi)
        for _ in range(G.FAILS_NEEDED):
            G.tick_guard(self.cfg)
            self.clock.advance(G.CHECK_EVERY_S)
        self.clock.advance(G.GRACE_S)
        G.tick_guard(self.cfg)
        self.assertNotIn(G.MARK_BEGIN, open(self.cfg.hosts).read())

    # ---------- broken guard can't break networking ----------
    def test_broken_guard_never_leaves_hosts_stuck(self):
        G.apply_hosts_block(self.cfg, ["reddit.com", "9gag.com"])
        # Destroy main guard entirely
        shutil.rmtree(self.cfg.support)
        # Even without advancing the clock, backup clears when support is gone
        G.tick_backup(self.cfg)
        text = open(self.cfg.hosts).read()
        self.assertNotIn(G.MARK_BEGIN, text)
        self.assertIn("127.0.0.1\tlocalhost", text)

    def test_waiting_page_matches_ophelia_palette(self):
        html = open(os.path.join(ROOT, "msg", "waiting.html")).read().lower()
        for c in ("#1e222a", "#e5e9f0", "#a3be8c"):
            self.assertIn(c, html)
        for w in ("override", "lock", "recalibrat", "protocol", "warning", "minute", "countdown"):
            self.assertNotIn(w, html)

    def test_health_ok_when_everything_in_place(self):
        h = G.check_health(self.cfg)
        self.assertTrue(h["extension"])
        self.assertTrue(h["hostFiles"])
        self.assertTrue(h["guardPlist"] and h["backupPlist"])
        self.assertFalse(G.is_unhealthy(h))
        self.assertFalse(G.tick_guard(self.cfg)["acted"])


if __name__ == "__main__":
    unittest.main()
