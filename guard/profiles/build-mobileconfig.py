#!/usr/bin/env python3
"""Build the Firefox force-install configuration profile (.mobileconfig).

Uses ExtensionSettings so Firefox keeps Lumi Tab Bridge installed from a
root-owned path. Cold Turkey is left alone (no mention of it). Output is
unsigned; `install.sh` installs it with `profiles install` (needs admin).
"""
import argparse, plistlib, uuid, os, sys

EXT_ID = "firefox-ctl@gabriel.local"

def build(xpi_url, out):
    # file:// URL of the root-owned signed xpi
    payload = {
        "PayloadDisplayName": "Lumi Tab Bridge",
        "PayloadIdentifier": "com.gabriel.lumi-tab-bridge.firefox",
        "PayloadType": "org.mozilla.firefox",
        "PayloadUUID": str(uuid.uuid4()).upper(),
        "PayloadVersion": 1,
        "EnterprisePoliciesEnabled": True,
        "ExtensionSettings": {
            EXT_ID: {
                "installation_mode": "force_installed",
                "install_url": xpi_url,
            },
            "*": {
                "installation_mode": "allowed",   # don't lock other add-ons (Cold Turkey stays free)
            },
        },
    }
    profile = {
        "PayloadContent": [payload],
        "PayloadDisplayName": "Lumi Tab Bridge",
        "PayloadIdentifier": "com.gabriel.lumi-tab-bridge",
        "PayloadRemovalDisallowed": False,          # removable via the 15-min queue + profiles -R
        "PayloadType": "Configuration",
        "PayloadUUID": str(uuid.uuid4()).upper(),
        "PayloadVersion": 1,
        "PayloadDescription": "Keeps the Lumi Tab Bridge Firefox add-on installed. Removable through the documented 15-minute uninstall request.",
    }
    with open(out, "wb") as f:
        plistlib.dump(profile, f)
    print(out)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--xpi-url", default="file:///Library/Application%20Support/LumiTabBridge/firefox-ctl-signed.xpi")
    ap.add_argument("-o", default="LumiTabBridge.mobileconfig")
    a = ap.parse_args()
    build(a.xpi_url, a.o)
