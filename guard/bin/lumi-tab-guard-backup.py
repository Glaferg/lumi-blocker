#!/usr/bin/env python3
"""Entry point for the independent backup LaunchDaemon."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from guard_lib import Config, tick_backup

def main():
    cfg = Config(root=os.environ.get("LUMI_GUARD_ROOT", "/"),
                 user=os.environ.get("LUMI_GUARD_USER", "gabriel"))
    tick_backup(cfg)

if __name__ == "__main__":
    main()
