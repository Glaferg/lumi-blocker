"""The installer names a 403 after a confirmed restart, and stays quiet while Ollama is down."""
import os
import pty
import select
import shutil
import subprocess
import tempfile
import textwrap
import unittest


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INSTALLER = os.path.join(ROOT, "installer", "Install Lumi.command")
STILL = "Ollama is still running without Lumi's origin"


class Installer403Test(unittest.TestCase):
    def test_reopened_app_still_403(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        bindir = os.path.join(tmp, "bin")
        home = os.path.join(tmp, "home")
        os.makedirs(bindir)
        app = os.path.join(home, "Applications", "Ollama.app", "Contents", "Resources")
        os.makedirs(app)
        cli = os.path.join(app, "ollama")
        with open(cli, "w", encoding="utf-8") as f:
            f.write("#!/bin/sh\nexit 0\n")
        os.chmod(cli, 0o755)
        state = os.path.join(tmp, "state")
        with open(state, "w", encoding="utf-8") as f:
            f.write("up\n")
        scripts = {
            "uname": "#!/bin/sh\n[ \"$1\" = -s ] && echo Darwin || echo Darwin\n",
            "curl": textwrap.dedent(f"""\
                #!/bin/bash
                if [[ " $* " == *" -S "* || " $* " == *" -fsS "* ]]; then
                  echo "curl: (7) Failed to connect" >&2
                fi
                if [[ "$*" == *api/version* ]]; then
                  read -r phase < "{state}"
                  [[ "$phase" == "up" ]]
                  exit $?
                fi
                if [[ "$*" == *api/show* ]]; then
                  printf '403'
                  exit 0
                fi
                if [[ "$*" == *Ollama-darwin.zip* ]]; then
                  echo "download error should stay visible" >&2
                  exit 1
                fi
                exit 0
                """),
            "osascript": textwrap.dedent(f"""\
                #!/bin/sh
                printf 'down\\n' > "{state}"
                exit 0
                """),
            "open": textwrap.dedent(f"""\
                #!/bin/sh
                printf 'up\\n' > "{state}"
                exit 0
                """),
            "launchctl": "#!/bin/sh\nexit 0\n",
            "sleep": "#!/bin/sh\nexit 0\n",
        }
        for name, body in scripts.items():
            path = os.path.join(bindir, name)
            with open(path, "w", encoding="utf-8") as f:
                f.write(body)
            os.chmod(path, 0o755)
        env = os.environ.copy()
        env["PATH"] = bindir + os.pathsep + env.get("PATH", "")
        env["HOME"] = home
        env["LUMI_ORIGIN"] = "moz-extension://abc"
        env["TERM"] = "xterm"
        master, slave = pty.openpty()
        proc = subprocess.Popen(
            ["bash", INSTALLER], stdin=slave, stdout=slave, stderr=slave,
            env=env, close_fds=True
        )
        os.close(slave)
        chunks = []
        sent = False
        while True:
            ready, _, _ = select.select([master], [], [], 5)
            if not ready:
                break
            try:
                data = os.read(master, 4096)
            except OSError:
                break
            if not data:
                break
            chunks.append(data)
            if not sent and b"Restart Ollama" in b"".join(chunks):
                os.write(master, b"y\n")
                sent = True
            if proc.poll() is not None and not select.select([master], [], [], 0.2)[0]:
                break
        os.close(master)
        proc.wait(timeout=10)
        out = b"".join(chunks).decode("utf-8", "replace")
        self.assertEqual(proc.returncode, 1, out)
        self.assertIn(STILL, out)
        self.assertNotIn("Ollama did not start", out)
        self.assertNotIn("Failed to connect", out)
        self.assertTrue(sent, out)



    def test_mocked_happy_path_steps_and_log(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        bindir = os.path.join(tmp, "bin")
        home = os.path.join(tmp, "home")
        os.makedirs(bindir)
        app = os.path.join(home, "Applications", "Ollama.app", "Contents", "Resources")
        os.makedirs(app)
        cli = os.path.join(app, "ollama")
        with open(cli, "w", encoding="utf-8") as f:
            f.write(
                "#!/bin/sh\n"
                "echo 'pulling manifest'\n"
                "echo 'pulling 8934d96d3f08: 100%'\n"
                "echo 'verifying sha256 digest'\n"
                "exit 0\n"
            )
        os.chmod(cli, 0o755)
        for name, body in {
            "uname": "#!/bin/sh\necho Darwin\n",
            "launchctl": "#!/bin/sh\nexit 0\n",
            "open": "#!/bin/sh\nexit 0\n",
            "osascript": "#!/bin/sh\nexit 0\n",
            "sleep": "#!/bin/sh\nexit 0\n",
            "curl": "#!/bin/bash\nif [[ \"$*\" == *api/show* ]]; then printf '200'; exit 0; fi\nexit 0\n",
        }.items():
            path = os.path.join(bindir, name)
            with open(path, "w", encoding="utf-8") as f:
                f.write(body)
            os.chmod(path, 0o755)
        env = os.environ.copy()
        env["PATH"] = bindir + os.pathsep + env.get("PATH", "")
        env["HOME"] = home
        env["LUMI_ORIGIN"] = "moz-extension://abc"
        env["TERM"] = "xterm"
        res = subprocess.run(["bash", INSTALLER], env=env, text=True, capture_output=True, timeout=15)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        for step in ["Step 1 of 5", "Step 2 of 5", "Step 3 of 5", "Step 4 of 5", "Step 5 of 5"]:
            self.assertIn(step, res.stdout)
        self.assertIn("Lumi Thorough Mode installed.", res.stdout)
        self.assertNotIn("verifying sha256 digest", res.stdout)
        log_file = os.path.join(home, "Library", "Logs", "Lumi", "install.log")
        self.assertTrue(os.path.exists(log_file))
        with open(log_file, encoding="utf-8") as lf:
            self.assertIn("verifying sha256 digest", lf.read())

    def test_pull_failure_points_to_log(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        bindir = os.path.join(tmp, "bin")
        home = os.path.join(tmp, "home")
        os.makedirs(bindir)
        app = os.path.join(home, "Applications", "Ollama.app", "Contents", "Resources")
        os.makedirs(app)
        cli = os.path.join(app, "ollama")
        with open(cli, "w", encoding="utf-8") as f:
            f.write("#!/bin/sh\necho 'raw pull failure detail' >&2\nexit 1\n")
        os.chmod(cli, 0o755)
        for name, body in {
            "uname": "#!/bin/sh\necho Darwin\n",
            "launchctl": "#!/bin/sh\nexit 0\n",
            "open": "#!/bin/sh\nexit 0\n",
            "osascript": "#!/bin/sh\nexit 0\n",
            "sleep": "#!/bin/sh\nexit 0\n",
            "curl": "#!/bin/bash\nif [[ \"$*\" == *api/show* ]]; then printf '200'; exit 0; fi\nexit 0\n",
        }.items():
            path = os.path.join(bindir, name)
            with open(path, "w", encoding="utf-8") as f:
                f.write(body)
            os.chmod(path, 0o755)
        env = os.environ.copy()
        env["PATH"] = bindir + os.pathsep + env.get("PATH", "")
        env["HOME"] = home
        env["LUMI_ORIGIN"] = "moz-extension://abc"
        env["TERM"] = "xterm"
        res = subprocess.run(["bash", INSTALLER], env=env, text=True, capture_output=True, timeout=15)
        self.assertEqual(res.returncode, 1)
        self.assertIn("~/Library/Logs/Lumi/install.log", res.stdout)
        self.assertNotIn("raw pull failure detail", res.stdout)
        log_file = os.path.join(home, "Library", "Logs", "Lumi", "install.log")
        with open(log_file, encoding="utf-8") as lf:
            self.assertIn("raw pull failure detail", lf.read())


if __name__ == "__main__":
    unittest.main()
