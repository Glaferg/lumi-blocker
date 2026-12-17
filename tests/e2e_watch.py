#!/usr/bin/env python3
"""Headless end-to-end test of `firefox-ctl watch` (box only; needs firefox-esr).

Uses network.dns.localDomains so reddit.com / tvtropes.org / example.org resolve
to a local http.server; nothing leaves the machine. Requires the native host to
be registered (install/install-native-host.sh) and uses a throwaway profile.
"""
import json, os, shutil, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = os.path.join(ROOT, "bin", "firefox-ctl")
XPI = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "firefox-ctl.xpi")
PORT = 8766
HOSTS = "reddit.com,old.reddit.com,tvtropes.org,example.org,notreddit.com"
FAIL = []
KEY = os.environ.get("LUMI_TEST_KEY", "/workspace/lumi-approval/lumi-approval-key.pem")


def lumi_sign(payload):
    p = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "lumi-approve.py"), "--key", KEY, payload],
                       capture_output=True, text=True, check=True)
    return p.stdout.strip()


def approved_stop():
    r = ctl("watch", "--stop")["result"]
    req = r["needsLumiApproval"][0]
    return r, ctl("approve", req["payload"], lumi_sign(req["payload"]))


class CtlError(RuntimeError):
    """firefox-ctl gave no result (bridge down or non-JSON), so callers that
    index ["result"] get a clear message instead of a bare KeyError."""


class CtlReply(dict):
    def __missing__(self, key):
        if key == "result":
            raise CtlError("firefox-ctl gave no result: " + str(self.get("error") or self.get("stdout") or "unknown")[:200])
        raise KeyError(key)


def ctl(*a):
    return CtlReply(_ctl(*a) or {"ok": False, "error": "no ctl reply"})


def _ctl(*a):
    last = None
    for attempt in range(3):
        p = subprocess.run([sys.executable, CLI, *a], capture_output=True, text=True, timeout=40)
        try:
            last = json.loads(p.stdout)
        except ValueError:
            last = {"ok": False, "error": "non-json ctl output", "stdout": (p.stdout or "")[:300],
                    "stderr": (p.stderr or "")[:300]}
        if last.get("ok") and "result" in last:
            return last
        err = str(last.get("error") or "")
        if "bridge not running" in err or "result" not in last:
            time.sleep(1.5)
            continue
        return last
    return last


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(detail)))
    if not cond:
        FAIL.append(name)


def tabs():
    return ctl("list")["result"]["tabs"]


def content_tabs():
    """Open pages only. The calm message carries closed addresses in back=."""
    out = []
    for t in tabs():
        url = t.get("url") or ""
        if t.get("messageScreen") or "message.html" in url:
            continue
        out.append(t)
    return out


def wait_for(pred, timeout=10):
    end = time.time() + timeout
    def ok():
        try:
            return pred()
        except CtlError:
            return False  # bridge briefly down: keep waiting
    while time.time() < end:
        if ok():
            return True
        time.sleep(0.3)
    return ok()


def make_profile():
    prof = tempfile.mkdtemp(prefix="fctl-e2e-")
    os.makedirs(os.path.join(prof, "extensions"))
    shutil.copy(XPI, os.path.join(prof, "extensions", "firefox-ctl@gabriel.local.xpi"))
    with open(os.path.join(prof, "user.js"), "w") as f:
        f.write('user_pref("xpinstall.signatures.required", false);\n'
                'user_pref("extensions.autoDisableScopes", 0);\n'
                'user_pref("extensions.enabledScopes", 15);\n'
                'user_pref("browser.shell.checkDefaultBrowser", false);\n'
                'user_pref("network.dns.localDomains", "%s");\n'
                'user_pref("network.stricttransportsecurity.preloadlist", false);\n'
                'user_pref("dom.security.https_first", false);\n'
                'user_pref("dom.security.https_only_mode", false);\n'
                'user_pref("browser.sessionstore.resume_from_crash", false);\n' % HOSTS)
    return prof


def start_ff(prof, *urls):
    bridge = os.path.expanduser("~/.firefox-ctl/bridge.json")
    if os.path.exists(bridge):
        os.remove(bridge)
    p = subprocess.Popen(["firefox-esr", "--headless", "--no-remote", "--profile", prof, "about:blank", *urls],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ok = wait_for(lambda: os.path.exists(bridge) and ctl("ping").get("ok"), 40)
    check("firefox + bridge up", ok)
    return p


def stop_ff(p):
    time.sleep(2)  # let storage flush
    p.terminate()
    try:
        p.wait(20)
    except subprocess.TimeoutExpired:
        p.kill()


def u(host, page="page.html"):
    return "http://%s:%d/%s" % (host, PORT, page)


def main():
    site = tempfile.mkdtemp(prefix="fctl-site-")
    for name, title in (("page.html", "Plain Page"), ("other.html", "Other Page")):
        with open(os.path.join(site, name), "w") as f:
            f.write("<!doctype html><title>%s</title>hi" % title)
    with open(os.path.join(site, "hop.html"), "w") as f:
        f.write('<!doctype html><title>Hop</title><meta http-equiv="refresh" content="1;url=%s">' % u("reddit.com", "other.html"))
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", site],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sites_file = os.path.expanduser("~/.firefox-ctl/watch-sites.txt")
    if os.path.exists(sites_file):
        os.remove(sites_file)
    prof = make_profile()
    ff = start_ff(prof)
    try:
        ctl("config", "approval-mode", "lumi")
        check("toolbar says Resting before any watch", ctl("watch", "--status")["result"].get("toolbar") == "Resting")
        ctl("open", u("example.org"))
        ctl("open", u("notreddit.com"), "--background")
        ctl("open", u("reddit.com"), "--background")
        ctl("open", u("tvtropes.org"), "--background")
        wait_for(lambda: sum(1 for t in tabs() if ":%d/" % PORT in t["url"]) == 4)
        before = {t["id"]: t["url"] for t in tabs()}

        r = ctl("watch", "--minutes", "60")["result"]
        check("start: active, 60 min", r["active"] and r["started"] and 59.5 < r["minutesLeft"] <= 60, r)
        check("default sites file created (18 sites)", os.path.exists(sites_file) and len(r["patterns"]) == 18, r["patterns"])
        check("endsAtLocal present", "endsAtLocal" in r, r)
        check("toolbar says Watching (blue icon) during a watch", r.get("toolbar") == "Watching", r)
        wait_for(lambda: not any(("reddit.com:" in t["url"] and "notreddit" not in t["url"]) or "tvtropes" in t["url"] for t in content_tabs()))
        now = tabs()
        urls = [t["url"] for t in content_tabs()]
        check("existing matching tabs closed (reddit.com, tvtropes.org)",
              not any(("reddit.com:" in x and "notreddit" not in x) or "tvtropes" in x for x in urls), urls)
        check("non-matching tabs untouched (example.org, notreddit.com, same ids)",
              all(any(t["id"] == i and t["url"] == v for t in now)
                  for i, v in before.items() if "example.org" in v or "notreddit" in v), (before, urls))
        msgs = [t for t in now if t.get("messageScreen")]
        check("exactly one calm message tab, gentle title", len(msgs) == 1 and msgs[0]["title"] == "A quiet moment", msgs)

        ctl("open", u("reddit.com"))
        check("newly created matching tab closed", wait_for(lambda: not any("//reddit.com:" in t["url"] for t in content_tabs())))
        ctl("open", u("example.org", "hop.html"), "--background")
        time.sleep(1)
        check("tab navigating to a match closed",
              wait_for(lambda: not any("hop.html" in t["url"] or "//reddit.com:" in t["url"] for t in content_tabs()), 12),
              [t["url"] for t in content_tabs()])
        check("still only one message tab", sum(1 for t in tabs() if t.get("messageScreen")) == 1)

        s = ctl("watch", "--status")["result"]
        check("status closedCount == 4", s["closedCount"] == 4, s)
        ends1 = s["endsAtMs"]

        r = ctl("watch", "--minutes", "30")["result"]
        check("shorter start while active does not shorten", r["endsAtMs"] == ends1 and not r["extended"], r)
        r = ctl("watch", "--minutes", "120", "--match", "pixiv.net")["result"]
        check("longer start extends", r["extended"] and r["endsAtMs"] > ends1 and "pixiv.net" in r["patterns"], r)
        r0 = ctl("watch", "--stop")["result"]
        check("stop without Lumi's approval changes nothing", not r0["shortened"] and r0["endsAtMs"] > ends1
              and r0["needsLumiApproval"][0]["action"] == "stop", r0)
        payload = r0["needsLumiApproval"][0]["payload"]
        bad = ctl("approve", payload, "A" * 86 + "==")
        check("forged signature refused", not bad["ok"] and "not Lumi's" in bad["error"], bad)
        other = payload.replace("|stop|", "|similar-off|")
        bad2 = ctl("approve", other, lumi_sign(payload))
        check("signature for a different action refused", not bad2["ok"], bad2)
        ap = ctl("approve", payload, lumi_sign(payload))
        r = ap["result"]
        started = s["startedAt"]
        check("Lumi-approved stop shortens to 15 min after start, stays active",
              ap["ok"] and r["shortened"] and r["active"] and 14 < r["minutesLeft"] <= 15, ap)
        again = ctl("approve", payload, lumi_sign(payload))
        check("approval can't be reused", not again["ok"] and "already used" in again["error"], again)
        r2, ap2 = approved_stop()
        check("second approved stop is a no-op", ap2["ok"] and not ap2["result"]["shortened"]
              and ap2["result"]["endsAtMs"] == r["endsAtMs"], ap2)
        # remembered list: dropping a site from the file doesn't remove it; approved remove does
        with open(sites_file) as f:
            keep = [l for l in f if "tvtropes" not in l]
        with open(sites_file, "w") as f:
            f.writelines(keep)
        rr = ctl("watch", "--minutes", "5")["result"]
        check("deleting a line from the sites file doesn't shrink the list", "tvtropes.org" in rr["patterns"], rr)
        rq = ctl("request", "remove", "tvtropes.org")["result"]["request"]
        ok = ctl("approve", rq["payload"], lumi_sign(rq["payload"]))
        check("Lumi-approved remove takes the site off", ok["ok"] and "tvtropes.org" not in ok["result"]["patterns"], ok)
        nos = ctl("watch", "--minutes", "5", "--no-similar")["result"]
        check("--no-similar needs approval", nos["similar"] and nos["needsLumiApproval"][0]["action"] == "similar-off", nos)
        ends_stop = r["endsAtMs"]
        closed_before = r["closedCount"]

        # Restart persistence: matching tab given on the command line at startup.
        stop_ff(ff)
        ff = start_ff(prof, u("reddit.com", "other.html"))
        s = ctl("watch", "--status")["result"]
        check("after restart: toolbar set to Watching on startup", s.get("toolbar") == "Watching", s)
        check("after restart: still active, same endsAt", s["active"] and s["endsAtMs"] == ends_stop
              and s["startedAt"] == started, s)
        check("after restart: startup matching tab closed",
              wait_for(lambda: not any("reddit.com:" in t["url"] and "notreddit" not in t["url"] for t in content_tabs()), 12),
              [t["url"] for t in content_tabs()])
        s = ctl("watch", "--status")["result"]
        check("after restart: closedCount increased", s["closedCount"] > closed_before, s)
        check("after restart: no second message tab", not any(t.get("messageScreen") for t in tabs()),
              [t["url"] for t in tabs()])
        check("non-matching tab opens fine during watch",
              ctl("open", u("example.org", "other.html"))["ok"] and
              wait_for(lambda: any("example.org" in t["url"] for t in tabs())))
        stop_ff(ff)

        # Expiry via alarm, in a fresh profile with a 1-minute window.
        prof2 = make_profile()
        ff = start_ff(prof2)
        ctl("config", "approval-mode", "lumi")
        r = ctl("watch", "--minutes", "1", "--sites-file", sites_file)["result"]
        check("1-minute watch starts", r["active"] and r["started"], r)
        r, ap = approved_stop()
        check("approved stop on a window shorter than 15 min changes nothing",
              ap["ok"] and not ap["result"]["shortened"] and ap["result"]["active"], ap)
        time.sleep(64)
        s = ctl("watch", "--status")["result"]
        check("expired after its time", not s["active"] and s["minutesLeft"] == 0, s)
        check("toolbar back to Resting (red icon) after expiry", s.get("toolbar") == "Resting", s)
        ctl("open", u("reddit.com"))
        time.sleep(3)
        check("after expiry matching tabs are left alone", any("//reddit.com:" in t["url"] for t in content_tabs()))
        bad = ctl("watch", "--minutes", "800")
        check("CLI rejects 800 minutes", not bad["ok"], bad)
    finally:
        stop_ff(ff)
        srv.terminate()
        if os.path.exists(sites_file):
            os.remove(sites_file)          # the test edited it; next run recreates the defaults
    print("\n%d failure(s)" % len(FAIL))
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
