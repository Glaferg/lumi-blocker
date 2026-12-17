"""Lumi Tab Guard — core logic (pure, sandboxable).

All paths go through a Config so tests run against a fake root with no
privileges. The real installer sets Config.root = "/" and Config.user to
Gabriel's short name. Nothing here talks to Cold Turkey, Docker, Ollama,
LibreChat, MongoDB, or any remote host.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import time
from dataclasses import dataclass, field
from typing import Callable, Iterable, List, Optional

MARK_BEGIN = "# BEGIN Lumi Tab Guard (auto; do not edit by hand)"
MARK_END = "# END Lumi Tab Guard"
UNINSTALL_WAIT_S = 15 * 60
HOSTS_BLOCK_S = 60 * 60
GRACE_S = 5 * 60                 # Firefox restart / update: don't fire yet
FAILS_NEEDED = 3                 # consecutive unhealthy checks before acting
CHECK_EVERY_S = 60
BACKUP_EVERY_S = 300
NEVER_BLOCK = frozenset({
    "localhost", "broadcasthost",
    "pepperdine.edu", "google.com", "gmail.com", "mail.google.com",
    "docs.google.com", "drive.google.com", "accounts.google.com",
    "arxiv.org", "wikipedia.org", "github.com", "stackoverflow.com",
    "getcoldturkey.com",
})
LOCAL_PORTS_SAFE = (8000, 3080, 5001)   # SillyTavern, LibreChat/Ophelia, KoboldCpp


@dataclass
class Config:
    root: str = "/"                          # sandbox: a temp dir
    user: str = "gabriel"
    home: str = ""                           # default: <root>/Users/<user>
    now: Callable[[], float] = time.time
    run: Callable[[List[str]], int] = field(default=lambda argv: 0)  # launchctl etc.
    notify: Callable[[dict], None] = field(default=lambda ev: None)

    def __post_init__(self):
        if not self.home:
            self.home = os.path.join(self.root, "Users", self.user)

    # ---- absolute paths (all under self.root) ----
    @property
    def support(self):
        return os.path.join(self.root, "Library", "Application Support", "LumiTabBridge")

    @property
    def backup(self):
        return os.path.join(self.root, "Library", "Application Support", "LumiTabBridgeBackup")

    @property
    def state_dir(self):
        return os.path.join(self.support, "state")

    @property
    def hosts(self):
        return os.path.join(self.root, "etc", "hosts")

    @property
    def daemons(self):
        return os.path.join(self.root, "Library", "LaunchDaemons")

    @property
    def nmh_sys(self):
        return os.path.join(self.root, "Library", "Application Support", "Mozilla", "NativeMessagingHosts")

    @property
    def nmh_user(self):
        return os.path.join(self.home, "Library", "Application Support", "Mozilla", "NativeMessagingHosts")

    @property
    def firefox_prefs(self):
        return os.path.join(self.root, "Library", "Preferences", "org.mozilla.firefox.plist")

    @property
    def profiles_ini(self):
        return os.path.join(self.home, "Library", "Application Support", "Firefox", "profiles.ini")

    @property
    def xpi(self):
        return os.path.join(self.support, "firefox-ctl-signed.xpi")

    @property
    def host_py(self):
        return os.path.join(self.support, "host", "firefox_ctl_host.py")

    @property
    def host_sh(self):
        return os.path.join(self.support, "host.sh")

    @property
    def watch_sites(self):
        return os.path.join(self.home, ".firefox-ctl", "watch-sites.txt")

    @property
    def uninstall_req(self):
        return os.path.join(self.state_dir, "uninstall-request.json")

    @property
    def health(self):
        return os.path.join(self.state_dir, "health.json")

    @property
    def events(self):
        return os.path.join(self.state_dir, "events.jsonl")

    @property
    def hosts_block_until(self):
        return os.path.join(self.state_dir, "hosts-block-until")

    @property
    def message_html(self):
        return os.path.join(self.support, "waiting.html")


# ---------- small file helpers ----------
def ensure_dir(p, mode=0o755):
    os.makedirs(p, exist_ok=True)
    try:
        os.chmod(p, mode)
    except OSError:
        pass


def write_atomic(path, data, mode=0o644):
    ensure_dir(os.path.dirname(path))
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or ".", prefix=".tmp")
    try:
        with os.fdopen(fd, "wb" if isinstance(data, bytes) else "w") as f:
            f.write(data)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, obj, mode=0o600):
    write_atomic(path, json.dumps(obj, indent=1) + "\n", mode)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def append_event(cfg: Config, kind: str, **extra):
    ensure_dir(cfg.state_dir, 0o700)
    row = dict(at=int(cfg.now()), kind=kind, **extra)
    with open(cfg.events, "a") as f:
        f.write(json.dumps(row) + "\n")
    try:
        os.chmod(cfg.events, 0o600)
    except OSError:
        pass
    try:
        cfg.notify(row)
    except Exception:
        pass


# ---------- hosts file (marked block; never touches school/localhost) ----------
HOST_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")


def normalize_host(h):
    if not isinstance(h, str):
        return None
    s = h.strip().lower().lstrip("!").replace("https://", "").replace("http://", "")
    s = s.split("/")[0].split("?")[0].split("#")[0].rstrip(".")
    if s.startswith("www."):
        s = s[4:]
    return s if HOST_RE.match(s) else None


def is_never_block(host):
    if not host:
        return True
    if host in NEVER_BLOCK:
        return True
    return any(host == n or host.endswith("." + n) for n in NEVER_BLOCK if "." in n) \
        or host.endswith(".edu") or host.endswith(".gov") \
        or host in ("127.0.0.1", "::1") or host.endswith(".local") or host.endswith(".localhost")


def load_watch_sites(path) -> List[str]:
    out = []
    try:
        with open(path) as f:
            for line in f:
                s = line.split("#", 1)[0].strip()
                if not s or s.startswith("!"):
                    continue
                h = normalize_host(s)
                if h and not is_never_block(h) and h not in out:
                    out.append(h)
    except OSError:
        pass
    return out


def strip_marked_block(text: str) -> str:
    out, skip = [], False
    for line in text.splitlines(True):
        if line.rstrip("\n") == MARK_BEGIN:
            skip = True
            continue
        if line.rstrip("\n") == MARK_END:
            skip = False
            continue
        if not skip:
            out.append(line)
    return "".join(out)


def build_hosts_block(sites: Iterable[str]) -> str:
    lines = [MARK_BEGIN, "# Temporary 60-minute distraction block while the guard restores itself."]
    for h in sites:
        if is_never_block(h):
            continue
        lines.append("127.0.0.1\t" + h)
        lines.append("127.0.0.1\twww." + h)
    lines.append(MARK_END)
    return "\n".join(lines) + "\n"


def apply_hosts_block(cfg: Config, sites: Iterable[str]) -> bool:
    """Insert/replace the marked block. Returns False if we refuse (safety)."""
    path = cfg.hosts
    try:
        with open(path) as f:
            cur = f.read()
    except OSError:
        return False
    # Refuse to write if the file looks nothing like a hosts file (broken / wrong path).
    if "localhost" not in cur and "127.0.0.1" not in cur:
        append_event(cfg, "hosts_refused", reason="hosts file has no localhost; refusing to touch it")
        return False
    clean = strip_marked_block(cur)
    if not clean.endswith("\n"):
        clean += "\n"
    block = build_hosts_block(sites)
    # Refuse if the block would somehow include a never-block host.
    for h in NEVER_BLOCK:
        if "\t" + h + "\n" in block or "\t" + h + "\r" in block:
            append_event(cfg, "hosts_refused", reason="never-block host leaked into block")
            return False
    write_atomic(path, clean + block, 0o644)
    until = int(cfg.now()) + HOSTS_BLOCK_S
    write_atomic(cfg.hosts_block_until, str(until) + "\n", 0o600)
    append_event(cfg, "hosts_block_on", until=until, n=len(list(sites)))
    return True


def remove_hosts_block(cfg: Config, reason: str = "expired") -> bool:
    path = cfg.hosts
    try:
        with open(path) as f:
            cur = f.read()
    except OSError:
        return False
    if MARK_BEGIN not in cur:
        if os.path.exists(cfg.hosts_block_until):
            try:
                os.unlink(cfg.hosts_block_until)
            except OSError:
                pass
        return False
    write_atomic(path, strip_marked_block(cur), 0o644)
    if os.path.exists(cfg.hosts_block_until):
        try:
            os.unlink(cfg.hosts_block_until)
        except OSError:
            pass
    append_event(cfg, "hosts_block_off", reason=reason)
    return True


def hosts_block_due(cfg: Config) -> bool:
    try:
        with open(cfg.hosts_block_until) as f:
            until = int(f.read().strip())
    except (OSError, ValueError):
        return False
    return cfg.now() >= until


# ---------- uninstall queue (15 min; never shortenable, even by sudo) ----------
def request_uninstall(cfg: Config, via: str = "user") -> dict:
    """Schedule removal. Running again does NOT reset or shorten the wait."""
    ensure_dir(cfg.state_dir, 0o700)
    cur = read_json(cfg.uninstall_req)
    if cur and isinstance(cur.get("requestedAt"), (int, float)):
        # Keep the earlier request; only record that someone asked again.
        cur["lastPingAt"] = int(cfg.now())
        cur["pings"] = int(cur.get("pings", 1)) + 1
        cur["via"] = cur.get("via", via)
        write_json(cfg.uninstall_req, cur)
        append_event(cfg, "uninstall_ping", via=via, dueAt=cur["dueAt"])
        return cur
    now = int(cfg.now())
    req = {"requestedAt": now, "dueAt": now + UNINSTALL_WAIT_S, "via": via, "pings": 1}
    write_json(cfg.uninstall_req, req)
    append_event(cfg, "uninstall_requested", via=via, dueAt=req["dueAt"])
    return req


def uninstall_status(cfg: Config) -> dict:
    cur = read_json(cfg.uninstall_req)
    if not cur:
        return {"pending": False}
    due = int(cur["dueAt"])
    left = max(0, due - int(cfg.now()))
    return {"pending": True, "requestedAt": cur["requestedAt"], "dueAt": due,
            "secondsLeft": left, "ready": left == 0, "via": cur.get("via"),
            "pings": cur.get("pings", 1)}


def cancel_uninstall_not_allowed(cfg: Config) -> dict:
    """There is no cancel. Documented so callers don't invent one."""
    return {"ok": False, "error": "an uninstall request cannot be cancelled or shortened"}


# ---------- health / tamper ----------
def firefox_running(cfg: Config) -> bool:
    # In production: pgrep -x firefox. Sandbox: look for a marker file.
    marker = os.path.join(cfg.state_dir, "firefox-running")
    if os.path.exists(marker):
        return True
    try:
        return cfg.run(["/usr/bin/pgrep", "-x", "firefox"]) == 0
    except Exception:
        return False


def profile_has_extension(cfg: Config) -> Optional[bool]:
    """True if firefox-ctl is installed & enabled; False if missing; None if unknown."""
    ini = cfg.profiles_ini
    if not os.path.exists(ini):
        return None
    try:
        text = open(ini).read()
    except OSError:
        return None
    # Prefer the Locked=1 Default= path under [Install...]
    path = None
    for block in re.split(r"\n(?=\[)", text):
        if "Default=" in block and ("Locked=1" in block or "Name=default-release" in block):
            m = re.search(r"^Default=(.+)$", block, re.M)
            if m:
                path = m.group(1).strip()
                break
    if not path:
        m = re.search(r"^Path=(.+)$", text, re.M)
        if not m:
            return None
        path = m.group(1).strip()
    if not path.startswith("/"):
        path = os.path.join(os.path.dirname(ini), path)
    # Sandbox homes already include Profiles/; real Firefox uses .../Firefox/Profiles/<id>
    ej = os.path.join(path, "extensions.json")
    if not os.path.exists(ej):
        # Also check the xpi drop-in
        xpi = os.path.join(path, "extensions", "firefox-ctl@gabriel.local.xpi")
        return os.path.exists(xpi)
    try:
        data = json.load(open(ej))
    except (OSError, ValueError):
        return None
    for a in data.get("addons", []):
        if a.get("id") == "firefox-ctl@gabriel.local":
            return bool(a.get("active")) and not a.get("userDisabled") and not a.get("appDisabled")
    return False


def host_files_ok(cfg: Config) -> bool:
    for p in (cfg.xpi, cfg.host_py, cfg.host_sh):
        if not os.path.exists(p):
            return False
    # Native messaging host registered (system or user)
    for d in (cfg.nmh_sys, cfg.nmh_user):
        j = os.path.join(d, "firefox_ctl.json")
        if os.path.exists(j):
            try:
                data = json.load(open(j))
            except (OSError, ValueError):
                continue
            if data.get("path") == cfg.host_sh and "firefox-ctl@gabriel.local" in data.get("allowed_extensions", []):
                return True
    return False


def daemon_plist_ok(cfg: Config, name: str) -> bool:
    return os.path.exists(os.path.join(cfg.daemons, name + ".plist"))


def check_health(cfg: Config) -> dict:
    return {
        "at": int(cfg.now()),
        "extension": profile_has_extension(cfg),
        "hostFiles": host_files_ok(cfg),
        "guardPlist": daemon_plist_ok(cfg, "com.gabriel.lumi-tab-guard"),
        "backupPlist": daemon_plist_ok(cfg, "com.gabriel.lumi-tab-guard-backup"),
        "firefoxRunning": firefox_running(cfg),
        "uninstall": uninstall_status(cfg),
        "hostsBlocked": os.path.exists(cfg.hosts_block_until) or (MARK_BEGIN in open(cfg.hosts).read() if os.path.exists(cfg.hosts) else False),
    }


def is_unhealthy(h: dict) -> bool:
    # Unknown extension state while Firefox is mid-restart: not yet unhealthy.
    if h["extension"] is False:
        return True
    if not h["hostFiles"]:
        return True
    if not h["guardPlist"] or not h["backupPlist"]:
        return True
    return False


def record_health(cfg: Config, h: dict) -> dict:
    prev = read_json(cfg.health, {"fails": 0, "firstFailAt": None, "lastOkAt": None})
    if is_unhealthy(h):
        if prev.get("fails", 0) == 0:
            prev["firstFailAt"] = int(cfg.now())
        prev["fails"] = int(prev.get("fails", 0)) + 1
    else:
        prev["fails"] = 0
        prev["firstFailAt"] = None
        prev["lastOkAt"] = int(cfg.now())
    prev["last"] = h
    write_json(cfg.health, prev)
    return prev


def should_intervene(cfg: Config, health_state: dict) -> bool:
    """Grace period + N consecutive fails. Never intervene during a pending uninstall's wait
    once the due time has passed (removal is handled separately)."""
    if health_state.get("fails", 0) < FAILS_NEEDED:
        return False
    first = health_state.get("firstFailAt")
    if first is None:
        return False
    return (cfg.now() - first) >= GRACE_S


# ---------- restore from backup ----------
def restore_from_backup(cfg: Config) -> List[str]:
    """Copy anything missing from the backup tree. Never deletes. Returns what was restored."""
    restored = []
    if not os.path.isdir(cfg.backup):
        append_event(cfg, "restore_failed", reason="no backup tree")
        return restored
    # Support tree (xpi, host, message page, scripts)
    for dirpath, _, files in os.walk(cfg.backup):
        rel = os.path.relpath(dirpath, cfg.backup)
        # state/ is live; don't overwrite uninstall requests etc. from backup
        if rel == "state" or rel.startswith("state" + os.sep):
            continue
        dst_dir = os.path.join(cfg.support, rel) if rel != "." else cfg.support
        ensure_dir(dst_dir)
        for n in files:
            src = os.path.join(dirpath, n)
            dst = os.path.join(dst_dir, n)
            if not os.path.exists(dst) or sha256_file(src) != sha256_file(dst):
                shutil.copy2(src, dst)
                restored.append(dst)
    # LaunchDaemon plists
    for name in ("com.gabriel.lumi-tab-guard", "com.gabriel.lumi-tab-guard-backup"):
        src = os.path.join(cfg.backup, "plists", name + ".plist")
        dst = os.path.join(cfg.daemons, name + ".plist")
        if os.path.exists(src) and (not os.path.exists(dst) or sha256_file(src) != sha256_file(dst)):
            ensure_dir(cfg.daemons)
            shutil.copy2(src, dst)
            restored.append(dst)
            try:
                cfg.run(["/bin/launchctl", "bootstrap", "system", dst])
            except Exception:
                pass
    # Native messaging host
    src = os.path.join(cfg.backup, "firefox_ctl.json")
    if os.path.exists(src):
        for d in (cfg.nmh_sys, cfg.nmh_user):
            ensure_dir(d)
            dst = os.path.join(d, "firefox_ctl.json")
            if not os.path.exists(dst) or sha256_file(src) != sha256_file(dst):
                shutil.copy2(src, dst)
                restored.append(dst)
    if restored:
        append_event(cfg, "restored", files=restored)
    return restored


# ---------- one tick of the main guard ----------
WAITING_HTML = """<!doctype html><meta charset=utf-8><title>A quiet moment</title>
<style>
:root{--bg:#1E222A;--text:#E5E9F0;--accent:#A3BE8C}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);
font:300 22px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
body{display:flex;align-items:center;justify-content:center}
main{max-width:32ch;text-align:center;padding:2rem}
.accent{height:2px;width:3rem;background:var(--accent);margin:0 auto 1.5rem;border:0}
p{margin:0}
</style><main><div class=accent></div>
<p>Take a slow breath, set the Mac down for a little while, and sip some water. Things will settle on their own.</p>
</main>"""


def tick_guard(cfg: Config) -> dict:
    """One pass of the main guard. Safe to call every minute."""
    # 1) Auto-remove a hosts block whose hour is up — even if nothing else works.
    if hosts_block_due(cfg) or (os.path.exists(cfg.hosts) and MARK_BEGIN in open(cfg.hosts).read()
                                and not os.path.exists(cfg.hosts_block_until)):
        # If the marker is present but the until-file is gone, still clear it (fail open for networking).
        if hosts_block_due(cfg) or not os.path.exists(cfg.hosts_block_until):
            remove_hosts_block(cfg, reason="auto")

    # 2) Uninstall queue: when due, remove everything and stop.
    st = uninstall_status(cfg)
    if st.get("ready"):
        return perform_uninstall(cfg)

    # 3) Health check with grace.
    h = check_health(cfg)
    state = record_health(cfg, h)
    acted = False
    if should_intervene(cfg, state):
        restored = restore_from_backup(cfg)
        sites = load_watch_sites(cfg.watch_sites)
        if not st.get("pending"):
            apply_hosts_block(cfg, sites)
            write_atomic(cfg.message_html, WAITING_HTML, 0o644)
            append_event(cfg, "tamper_response", restored=len(restored), sites=len(sites))
        else:
            append_event(cfg, "tamper_restored_ok", restored=len(restored),
                         note="uninstall pending; no hosts block")
        acted = True
    return {"health": h, "state": state, "acted": acted, "uninstall": st}


def tick_backup(cfg: Config) -> dict:
    """Independent watcher: if the main support tree or plists vanish, put them back.
    Also the networking failsafe: if a hosts block is past due, OR the main support
    tree is gone while a block is still marked, clear the block. Never breaks networking."""
    restored = []
    support_missing = not os.path.isdir(cfg.support)
    # Failsafe first, before we recreate anything that might hide the until-file.
    if os.path.exists(cfg.hosts) and MARK_BEGIN in open(cfg.hosts).read():
        if hosts_block_due(cfg) or support_missing or not os.path.exists(cfg.hosts_block_until):
            remove_hosts_block(cfg, reason="backup-failsafe")
    # If the main support dir is gone, recreate from backup.
    if support_missing and os.path.isdir(cfg.backup):
        shutil.copytree(cfg.backup, cfg.support, dirs_exist_ok=True)
        # Don't let a copied state/ clobber a live uninstall request — state lives only in support.
        restored.append(cfg.support)
        append_event(cfg, "backup_recreated_support")
    # If individual critical files are missing, restore them.
    for rel in ("firefox-ctl-signed.xpi", "host/firefox_ctl_host.py", "host.sh",
                "plists/com.gabriel.lumi-tab-guard.plist",
                "plists/com.gabriel.lumi-tab-guard-backup.plist",
                "firefox_ctl.json", "waiting.html"):
        src = os.path.join(cfg.backup, rel)
        # plists go to LaunchDaemons; nmh json goes to Mozilla; rest to support
        if rel.startswith("plists/"):
            dst = os.path.join(cfg.daemons, os.path.basename(rel))
        elif rel == "firefox_ctl.json":
            dst = os.path.join(cfg.nmh_sys, "firefox_ctl.json")
        else:
            dst = os.path.join(cfg.support, rel)
        if os.path.exists(src) and not os.path.exists(dst):
            ensure_dir(os.path.dirname(dst))
            shutil.copy2(src, dst)
            restored.append(dst)
    if restored:
        append_event(cfg, "backup_restored", files=restored)
    return {"restored": restored}


def perform_uninstall(cfg: Config) -> dict:
    """Actually remove the guard. Only called after the 15-minute wait."""
    remove_hosts_block(cfg, reason="uninstall")
    # Unload daemons first.
    for name in ("com.gabriel.lumi-tab-guard", "com.gabriel.lumi-tab-guard-backup"):
        plist = os.path.join(cfg.daemons, name + ".plist")
        try:
            cfg.run(["/bin/launchctl", "bootout", "system/" + name])
        except Exception:
            pass
        if os.path.exists(plist):
            try:
                os.unlink(plist)
            except OSError:
                pass
    # Remove native messaging host registrations we own.
    for d in (cfg.nmh_sys, cfg.nmh_user):
        j = os.path.join(d, "firefox_ctl.json")
        if os.path.exists(j):
            try:
                os.unlink(j)
            except OSError:
                pass
    # Record the event while state_dir still exists, then remove the trees.
    append_event(cfg, "uninstalled")
    for d in (cfg.support, cfg.backup):
        if os.path.isdir(d):
            shutil.rmtree(d, ignore_errors=True)
    # Also drop the Firefox force-install profile (best-effort).
    try:
        cfg.run(["/usr/bin/profiles", "remove", "-identifier", "com.gabriel.lumi-tab-bridge"])
    except Exception:
        pass
    return {"ok": True, "removed": True}


# ---------- waiting message (no countdown) ----------
def waiting_message_text() -> str:
    """Ophelia-styled: under 25 words, warm, zero-shame, one physical action, no time wording."""
    return ("Take a slow breath, set the Mac down for a little while, and sip some water. "
            "Things will settle on their own.")
