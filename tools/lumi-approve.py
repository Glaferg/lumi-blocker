#!/usr/bin/env python3
"""Lumi's side: sign an approval request from `firefox-ctl request ...` / `watch --stop`.

  lumi-approve.py --key /path/to/lumi-approval-key.pem 'lumi-approve|v1|stop||<nonce>|<expires>'

Prints the base64 Ed25519 signature. The private key must stay with Lumi (never in this repository, and never on
the user's computer). Uses the `cryptography` package if present, else the openssl CLI.
"""
import argparse, base64, subprocess, sys, tempfile, os

ap = argparse.ArgumentParser()
ap.add_argument("--key", required=True)
ap.add_argument("payload")
a = ap.parse_args()
if not a.payload.startswith("lumi-approve|v1|"):
    sys.exit("not an approval payload")
data = a.payload.encode()
try:
    from cryptography.hazmat.primitives.serialization import load_pem_private_key
    sig = load_pem_private_key(open(a.key, "rb").read(), None).sign(data)
except ImportError:
    with tempfile.NamedTemporaryFile(delete=False) as f:
        f.write(data)
    try:
        sig = subprocess.run(["openssl", "pkeyutl", "-sign", "-inkey", a.key, "-rawin", "-in", f.name],
                             check=True, capture_output=True).stdout
    finally:
        os.unlink(f.name)
print(base64.b64encode(sig).decode())
