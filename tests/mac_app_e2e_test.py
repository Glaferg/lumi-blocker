"""Install Lumi.app end to end on Linux with mocked macOS tools.

The real window is JXA/AppKit and needs a Mac. Here a stand-in for osascript
plays the window's part exactly: it starts Resources/Install Lumi.command with
--gui EVENTS ANSWERS, reads the events, and answers the restart question.
"""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import textwrap
import time
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORIGIN = "moz-extension://0a1b2c3d-1111-2222-3333-444455556666"

BUILD = textwrap.dedent("""
const fs = require("fs"), path = require("path");
const install = require(process.argv[1] + "/extension/install.js");
const ext = process.argv[1] + "/extension";
install.buildMacZip(async p => fs.readFileSync(path.join(ext, p), "utf8"),
  async p => new Uint8Array(fs.readFileSync(path.join(ext, p))), process.argv[2])
  .then(z => fs.writeFileSync(process.argv[3], z));
""")

UI = textwrap.dedent("""\
    #!/usr/bin/env python3
    import json, os, subprocess, sys, time
    assert sys.argv[1:3] == ["-l", "JavaScript"], sys.argv
    ui, res = sys.argv[3], sys.argv[4]
    assert os.path.basename(ui) == "installer-ui.js" and os.path.isfile(ui), ui
    tmp = os.environ["MOCK_TMP"]
    ev, ans = os.path.join(tmp, "events"), os.path.join(tmp, "answers")
    open(ev, "w").close()
    proc = subprocess.Popen(["/bin/bash", os.path.join(res, "Install Lumi.command"), "--gui", ev, ans],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    seen, events, deadline = 0, [], time.time() + 30
    while time.time() < deadline:
        lines = open(ev).read().split("\\n")[:-1]
        for line in lines[seen:]:
            parts = line.split("\\t")
            events.append(parts)
            if parts[0] == "ASK":
                with open(ans, "w") as f:
                    f.write(os.environ.get("MOCK_ANSWER", "n") + "\\n")
        seen = len(lines)
        if proc.poll() is not None and len(open(ev).read().split("\\n")[:-1]) == seen:
            break
        time.sleep(0.02)
    json.dump({"rc": proc.wait(), "events": events}, open(os.environ["MOCK_OUT"], "w"))
""")


def write(path, body, mode=0o755):
    with open(path, "w", encoding="utf-8") as f:
        f.write(body)
    os.chmod(path, mode)


class MacAppE2E(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        zpath = os.path.join(self.tmp, "Install Lumi.zip")
        r = subprocess.run(["node", "-e", BUILD, ROOT, ORIGIN, zpath], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.zip_size = os.path.getsize(zpath)
        self.unpacked = os.path.join(self.tmp, "Downloads")
        with zipfile.ZipFile(zpath) as z:
            for info in z.infolist():
                z.extract(info, self.unpacked)
                mode = info.external_attr >> 16
                if mode and not stat.S_ISDIR(mode):
                    os.chmod(os.path.join(self.unpacked, info.filename), mode & 0o777)
        self.app = os.path.join(self.unpacked, "Install Lumi.app")
        self.bindir = os.path.join(self.tmp, "bin")
        self.home = os.path.join(self.tmp, "home")
        os.makedirs(self.bindir)
        os.makedirs(self.home)
        self.state = os.path.join(self.tmp, "state")

    def mocks(self, first_code="200", pull_ok=True, running=True):
        res = os.path.join(self.home, "Applications", "Ollama.app", "Contents", "Resources")
        os.makedirs(res, exist_ok=True)
        pull = ("echo 'pulling manifest'; echo 'pulling 8934: 100%'; echo 'verifying sha256 digest'; exit 0"
                if pull_ok else "echo 'raw pull failure detail' >&2; exit 1")
        write(os.path.join(res, "ollama"), "#!/bin/bash\n" + pull + "\n")
        write(self.state, "up\n" if running else "down\n", 0o644)
        st, quit_log = self.state, os.path.join(self.tmp, "quits")
        write(os.path.join(self.bindir, "uname"), "#!/bin/sh\necho Darwin\n")
        write(os.path.join(self.bindir, "launchctl"), "#!/bin/sh\nexit 0\n")
        write(os.path.join(self.bindir, "sleep"), "#!/bin/sh\nexit 0\n")
        write(os.path.join(self.bindir, "osascript"), f"#!/bin/sh\necho quit >> '{quit_log}'\nprintf 'down\\n' > '{st}'\n")
        write(os.path.join(self.bindir, "open"), f"#!/bin/sh\nprintf 'reopened\\n' > '{st}'\n")
        write(os.path.join(self.bindir, "curl"), textwrap.dedent(f"""\
            #!/bin/bash
            read -r ph < '{st}'
            if [[ "$*" == *api/version* ]]; then [[ "$ph" != down ]]; exit $?; fi
            if [[ "$*" == *api/show* ]]; then
              case "$ph" in up) printf '{first_code}';; reopened) printf '200';; *) printf '000';; esac
              exit 0
            fi
            exit 0
        """))
        self.quit_log = quit_log

    def launch(self, answer="n", args=()):
        ui = os.path.join(self.tmp, "fake-osascript")
        write(ui, UI)
        out = os.path.join(self.tmp, "out.json")
        env = dict(os.environ, PATH=self.bindir + os.pathsep + os.environ["PATH"], HOME=self.home,
                   LUMI_OSASCRIPT=ui, MOCK_TMP=self.tmp, MOCK_OUT=out, MOCK_ANSWER=answer, TERM="dumb")
        env.pop("LUMI_ORIGIN", None)
        r = subprocess.run([os.path.join(self.app, "Contents", "MacOS", "Install Lumi"), *args],
                           env=env, capture_output=True, text=True, timeout=60)
        if args:
            return r
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        with open(out, encoding="utf-8") as f:
            return json.load(f)

    def log_text(self):
        with open(os.path.join(self.home, "Library", "Logs", "Lumi", "install.log"), encoding="utf-8") as f:
            return f.read()

    def test_happy_path_steps_in_order_and_done(self):
        self.mocks()
        res = self.launch()
        self.assertEqual(res["rc"], 0, res)
        steps = [int(e[1]) for e in res["events"] if e[0] == "STEP"]
        self.assertEqual(steps, [1, 2, 3, 4, 5])
        self.assertTrue(all(e[2] == "5" for e in res["events"] if e[0] == "STEP"))
        self.assertEqual(res["events"][-1][0], "DONE")
        self.assertFalse([e for e in res["events"] if e[0] in ("FAIL", "ASK")])
        self.assertIn("verifying sha256 digest", self.log_text())
        plist = os.path.join(self.home, "Library", "LaunchAgents", "com.lumi.ollama-origins.plist")
        self.assertTrue(os.path.exists(plist))
        with open(os.path.join(self.home, "Library", "Application Support", "Lumi", "ollama-origin.txt")) as f:
            self.assertEqual(f.read().strip(), ORIGIN)
        self.assertLess(self.zip_size, 200 * 1024)

    def test_restart_yes_restarts_once_then_done(self):
        self.mocks(first_code="403")
        res = self.launch(answer="y")
        self.assertEqual(res["rc"], 0, res)
        asks = [e for e in res["events"] if e[0] == "ASK"]
        self.assertEqual(len(asks), 1)
        self.assertEqual(asks[0][1], "restart")
        self.assertEqual(res["events"][-1][0], "DONE")
        with open(self.quit_log) as f:
            self.assertEqual(f.read().count("quit"), 1)

    def test_restart_not_now_never_quits_ollama_and_fails_gently(self):
        self.mocks(first_code="403")
        res = self.launch(answer="n")
        self.assertEqual(res["rc"], 1, res)
        self.assertFalse(os.path.exists(self.quit_log))
        fail = [e for e in res["events"] if e[0] == "FAIL"]
        self.assertEqual(len(fail), 1)
        self.assertIn("Leaving Ollama running", fail[0][2])
        self.assertEqual(fail[0][3], "~/Library/Logs/Lumi/install.log")

    def test_pull_failure_reports_plain_words_and_log(self):
        self.mocks(pull_ok=False)
        res = self.launch()
        self.assertEqual(res["rc"], 1)
        fail = [e for e in res["events"] if e[0] == "FAIL"][0]
        self.assertIn("Gemma couldn't finish downloading", fail[1])
        self.assertNotIn("raw pull failure detail", json.dumps(res["events"]))
        self.assertIn("raw pull failure detail", self.log_text())

    def test_progress_events_carry_percent(self):
        self.mocks()
        res = self.launch()
        prog = [e for e in res["events"] if e[0] == "PROGRESS"]
        self.assertTrue(prog)
        self.assertTrue(all(len(e) == 3 for e in prog))

    def test_launcher_passes_dry_run_and_uninstall_to_the_engine(self):
        self.mocks()
        r = self.launch(args=("--dry-run",))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Lumi Thorough Mode dry-run complete.", r.stdout)
        self.launch()
        r = self.launch(args=("--uninstall",))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Removed the Lumi Ollama origins helper.", r.stdout)
        self.assertFalse(os.path.exists(os.path.join(self.home, "Library", "LaunchAgents", "com.lumi.ollama-origins.plist")))


if __name__ == "__main__":
    unittest.main()
