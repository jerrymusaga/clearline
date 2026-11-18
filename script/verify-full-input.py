#!/usr/bin/env python3
"""Verify a contract on Sourcify with the full compiler input of the script that deployed it.

Foundry compiles a deploy script together with everything it imports. With the IR pipeline, the
bytecode of a contract that script creates depends on the other files in that compilation, so
Sourcify, which recompiles with only the contract's own sources, answers `extra_file_input_bug`.
This sends the script's whole compiler input instead.

  forge build script/Deploy.s.sol --build-info --force
  python3 script/verify-full-input.py 84532 0x... src/ClearlineSpoke.sol:ClearlineSpoke

The compiler version defaults to the one this repository pins (foundry.toml).
"""
import glob
import json
import sys
import time
import urllib.error
import urllib.request

SOLC = "0.8.29+commit.ab55807c"
API = "https://sourcify.dev/server/v2"


def build_info_for(path: str, name: str) -> dict:
    for f in glob.glob("out/build-info/*.json"):
        info = json.load(open(f))
        if "input" in info and name in info.get("output", {}).get("contracts", {}).get(path, {}):
            return info
    sys.exit(f"no build-info with the full input for {path}:{name}; run forge build <script> --build-info --force")


def main() -> None:
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    chain, address, identifier = sys.argv[1:4]
    path, name = identifier.split(":")
    info = build_info_for(path, name)
    body = {"stdJsonInput": info["input"], "compilerVersion": SOLC, "contractIdentifier": identifier}
    request = urllib.request.Request(
        f"{API}/verify/{chain}/{address}",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        job = json.loads(urllib.request.urlopen(request, timeout=90).read())["verificationId"]
    except urllib.error.HTTPError as error:
        sys.exit(error.read().decode())
    for _ in range(60):
        status = json.loads(urllib.request.urlopen(f"{API}/verify/{job}", timeout=30).read())
        if status.get("isJobCompleted"):
            break
        time.sleep(3)
    contract = status.get("contract") or {}
    error = status.get("error") or {}
    print(identifier, address, contract.get("match") or error.get("customCode"))


if __name__ == "__main__":
    main()
