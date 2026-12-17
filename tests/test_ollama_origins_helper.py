"""Lumi login helper (com.lumi.ollama-origins): sets OLLAMA_ORIGINS, then restarts
Ollama only when it refuses Lumi's origin (403). Runs the generated script against
fake launchctl/curl/osascript/pgrep/pkill/open commands. No real Ollama is touched."""
import os, re, subprocess, tempfile, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INSTALLER = os.path.join(ROOT, "installer", "Install Lumi.command")
ORIGIN = "moz-extension://11111111-2222-3333-4444-555555555555"

FAKES = {
"launchctl": r'''#!/bin/bash
f="$STATE/env"
case "$1" in
  getenv) [[ -f "$f" ]] && cat "$f"; exit 0 ;;
  setenv) printf '%s' "$3" > "$f"; echo setenv >> "$STATE/log" ;;
  unsetenv) rm -f "$f" ;;
esac''',
"curl": r'''#!/bin/bash
n=$(cat "$STATE/curl_n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$STATE/curl_n"
if [[ -f "$STATE/restarted" ]]; then cat "$STATE/after"; exit 0; fi
codes=($(cat "$STATE/codes")); i=$((n-1)); last=$((${#codes[@]}-1)); [[ $i -gt $last ]] && i=$last
printf '%s' "${codes[$i]}"''',
"osascript": r'''#!/bin/bash
echo osascript >> "$STATE/log"
if [[ -f "$STATE/quit_cancels" ]]; then echo "execution error: User canceled. (-128)" >&2; exit 1; fi
rm -f "$STATE/running"''',
"pgrep": r'''#!/bin/bash
[[ -f "$STATE/running" ]] && { echo 4242; exit 0; }; exit 1''',
"pkill": r'''#!/bin/bash
echo "pkill $*" >> "$STATE/log"; rm -f "$STATE/running"''',
"open": r'''#!/bin/bash
echo "open $*" >> "$STATE/log"; touch "$STATE/restarted" "$STATE/running"; rm -f "$STATE/psenv"''',
"ps": r'''#!/bin/bash
cat "$STATE/psenv" 2>/dev/null; exit 0''',
"sleep": "#!/bin/bash\nexit 0",
}

def build_helper(tmp):
    src = open(INSTALLER).read()
    m = re.search(r'cat > "\$\{HELPER\}" <<EOF\n(.*?)\nEOF\n', src, re.S)
    assert m, "helper heredoc not found"
    block = 'cat > "$HELPER" <<EOF\n' + m.group(1) + '\nEOF\n'
    out = os.path.join(tmp, "ollama-origins.sh")
    subprocess.run(["bash", "-c", block], env={"HELPER": out, "ORIGIN": ORIGIN, "PATH": "/usr/bin:/bin"}, check=True)
    return out

class HelperTest(unittest.TestCase):
    def run_case(self, codes, after="404", running=True, quit_cancels=False, env=None, psenv="", extra_env=None):
        tmp = tempfile.mkdtemp()
        st = os.path.join(tmp, "state"); os.mkdir(st)
        bindir = os.path.join(tmp, "bin"); os.mkdir(bindir)
        for name, body in FAKES.items():
            p = os.path.join(bindir, name); open(p, "w").write(body + "\n"); os.chmod(p, 0o755)
        open(os.path.join(st, "codes"), "w").write(" ".join(codes))
        open(os.path.join(st, "after"), "w").write(after)
        if psenv: open(os.path.join(st, "psenv"), "w").write(psenv)
        if running: open(os.path.join(st, "running"), "w").close()
        if quit_cancels: open(os.path.join(st, "quit_cancels"), "w").close()
        if env is not None: open(os.path.join(st, "env"), "w").write(env)
        helper = build_helper(tmp)
        e = {"PATH": bindir + ":/usr/bin:/bin", "STATE": st}
        e.update(extra_env or {})
        r = subprocess.run(["/bin/bash", helper], env=e, capture_output=True, text=True, timeout=30)
        lp, ep = os.path.join(st, "log"), os.path.join(st, "env")
        log = open(lp).read() if os.path.exists(lp) else ""
        envv = open(ep).read() if os.path.exists(ep) else ""
        return r, log, envv

    def test_ok_answer_means_no_restart(self):
        r, log, envv = self.run_case(["404"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(envv, ORIGIN)
        self.assertNotIn("open", log); self.assertNotIn("osascript", log)

    def test_403_quits_and_relaunches_with_origins(self):
        r, log, envv = self.run_case(["403"])
        self.assertIn("osascript", log)
        self.assertIn("open -g -a Ollama --env OLLAMA_ORIGINS=" + ORIGIN, log)
        self.assertEqual(log.count("open "), 1, log)

    def test_user_canceled_quit_falls_back_to_pkill(self):
        r, log, envv = self.run_case(["403"], quit_cancels=True)
        self.assertIn("pkill -x Ollama", log)
        self.assertIn("pkill -x ollama", log)
        self.assertIn("open -g -a Ollama", log)

    def test_waits_while_ollama_starts(self):
        r, log, envv = self.run_case(["000", "000", "404"])
        self.assertNotIn("open", log)

    def test_running_without_variable_restarts(self):
        r, log, envv = self.run_case(["404"], psenv="/Applications/Ollama.app/Contents/Resources/ollama serve HOME=/Users/x PATH=/usr/bin")
        self.assertIn("open -g -a Ollama", log)

    def test_running_with_variable_left_alone(self):
        r, log, envv = self.run_case(["404"], psenv="ollama serve HOME=/Users/x OLLAMA_ORIGINS=" + ORIGIN)
        self.assertNotIn("open", log)

    def test_idempotent_keeps_existing_origins_and_restarts_once(self):
        r, log, envv = self.run_case(["403"], after="403", env="http://localhost")
        self.assertEqual(envv, "http://localhost," + ORIGIN)
        self.assertEqual(log.count("open "), 1, log)
        r, log2, envv2 = self.run_case(["404"], env=envv)
        self.assertEqual(envv2, envv)
        self.assertNotIn("setenv", log2)

    def test_installer_run_does_not_restart(self):
        r, log, envv = self.run_case(["403"], extra_env={"LUMI_NO_RESTART": "1"})
        self.assertNotIn("open", log)
        self.assertEqual(envv, ORIGIN)

if __name__ == "__main__":
    unittest.main()
