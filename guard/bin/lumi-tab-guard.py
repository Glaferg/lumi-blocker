#!/usr/bin/env python3
"""Entry point for the main LaunchDaemon (com.gabriel.lumi-tab-guard)."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from guard_lib import Config, tick_guard, request_uninstall, uninstall_status, waiting_message_text

def main():
    cfg = Config(root=os.environ.get("LUMI_GUARD_ROOT", "/"),
                 user=os.environ.get("LUMI_GUARD_USER", "gabriel"))
    if len(sys.argv) > 1 and sys.argv[1] == "request-uninstall":
        import json
        print(json.dumps(request_uninstall(cfg, via="cli")))
        print(waiting_message_text())
        return
    if len(sys.argv) > 1 and sys.argv[1] == "status":
        import json
        from guard_lib import check_health
        print(json.dumps({"health": check_health(cfg), "uninstall": uninstall_status(cfg)}, indent=1))
        return
    tick_guard(cfg)

if __name__ == "__main__":
    main()
