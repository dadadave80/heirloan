"""Sepolia ENSv2 smoke. ENS_CLI_DIR points to the pinned ensdomains/ens-cli clone.

Run `bun install --frozen-lockfile --ignore-scripts` there, then use
`python3 spikes/S5Names.py check|run|verify <owner-address> [foundry-account]`.
Reads are public. Only run signs. Registration secret lives under ignored .env-s5.
"""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

CLI_REV = "9aa8a8cc3d5804b0c094babce135fed3089646c2"
CATALOG = "https://docs.ens.domains/learn/deployments/"
PARENT = "heirloan.eth"
NAMES = (PARENT, f"seed.{PARENT}", f"applicant.seed.{PARENT}")
RECORD = "Heirloan's in-house credit applicant on Hedera testnet."
ROOT = Path(__file__).resolve().parents[1]


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def catalog(html):
    names = ("ETHRegistrar", "ETHRegistry", "MockUSDC", "VerifiableFactory", "UpgradableUniversalResolverProxy")
    deployments = {}
    revisions = set()
    for name in names:
        rows = [row for row in re.findall(r"<tr\b[^>]*>.*?</tr>", html, re.S)
                if re.search(r"/deployments/sepolia/" + name + r"\.json\"", row)]
        require(len(rows) == 1, f"Missing or ambiguous Sepolia deployment for {name}")
        row = rows[0]
        ref = re.search(r"github.com/ensdomains/contracts-v2/blob/([0-9a-f]{40})/contracts/deployments/sepolia/", row)
        addr = re.search(r">(0x[0-9a-fA-F]{40})</td>", row)
        require(ref and addr, "Invalid deployment row")
        revisions.add(ref[1])
        deployments[name] = addr[1].lower()
    require(len(revisions) == 1, "Mixed deployment revisions")
    return deployments, revisions.pop()


def output(*args, env=None):
    p = subprocess.run(args, stdout=subprocess.PIPE, text=True, env=env, check=False)
    require(p.returncode == 0, f"{Path(args[0]).name} failed")
    return p.stdout.strip()


def check_tx(tx, target):
    require(tx["to"].lower() == target.lower() and int(tx.get("value", 0)) == 0,
            "Unexpected Sepolia destination or ETH payment")
    require(re.fullmatch(r"0x(?:[\da-fA-F]{2}){4,}", tx["data"]), "Invalid calldata")
    return tx["data"]


def main(cmd, owner, signer=None):
    require(cmd in ("check", "run", "verify"), "Expected check, run or verify")
    require(re.fullmatch(r"0x[0-9a-fA-F]{40}", owner) and int(owner, 16), "Invalid owner")
    cli = Path(os.environ["ENS_CLI_DIR"]).resolve()
    require(output("git", "-C", str(cli), "rev-parse", "HEAD") == CLI_REV, "Unexpected ENS CLI revision")
    require(not output("git", "-C", str(cli), "status", "--porcelain", "--untracked-files=no"), "Modified ENS CLI")
    rpc = os.environ.get("SEPOLIA_RPC_URL") or "https://ethereum-sepolia-rpc.publicnode.com"
    env = dict(os.environ, ETH_RPC_URL=rpc)
    require(output("cast", "chain-id", env=env) == "11155111", "Expected Sepolia")
    contracts, revision = catalog(output("curl", "-fsSL", "--max-time", "20", CATALOG))
    registrar = contracts["ETHRegistrar"]
    token = contracts["MockUSDC"]
    factory = contracts["VerifiableFactory"]

    def ens(*args):
        return json.loads(output("bun", str(cli / "src/index.ts"), *args, "--chain", "sepolia", "--json",
                                 "--universal-resolver", contracts["UpgradableUniversalResolverProxy"], env=env))

    def read_uint(address, sig, *args):
        return int(output("cast", "call", address, sig, *args, env=env).split()[0])

    def send(target, data):
        receipt = json.loads(output("cast", "send", target, "--data", data, "--account", signer,
                                    "--from", owner, "--chain", "11155111", "--json", env=env))
        receipt = receipt.get("data", receipt)
        require(receipt["status"] in ("0x1", 1), "Transaction reverted")
        print("https://sepolia.etherscan.io/tx/" + receipt["transactionHash"], flush=True)

    def send_prepared(tx, target):
        send(target, check_tx(tx, target))

    def verify():
        for name in NAMES:
            state = ens("whois", name)
            require(state["kind"] == "v2" and state["status"] == "REGISTERED" and
                    state["owner"].lower() == owner.lower(), f"Missing registry entry for {name}")
            resolved = ens("get", "address", name)
            require((resolved["address"] or "").lower() == owner.lower(), "Address mismatch: " + name)
            print(json.dumps(resolved))
        text = ens("get", "text", NAMES[-1], "--key", "agent-context")
        require(text["value"] == RECORD, "Unexpected ENSIP-26 record")
        print(json.dumps(text))

    if cmd == "verify":
        return verify()
    avail = ens("available", PARENT)
    require(avail["version"] == "v2" and avail["registrar"].lower() == registrar and
            avail["registry"].lower() == contracts["ETHRegistry"], "Deployment catalog mismatch")
    price = ens("price", PARENT, "--payment-token", token) if avail["available"] else None
    if price:
        require(price["paymentToken"].lower() == token and price["registrar"].lower() == registrar, "Wrong price target")
    balance = read_uint(token, "balanceOf(address)(uint256)", owner)
    print(json.dumps({"revision": revision, "block": output("cast", "block-number", env=env),
                      "available": avail["available"], "owner": owner, "gasWei": output("cast", "balance", owner, env=env),
                      "mockUsdcUnits": balance, "oneYearPriceUnits": price["total"] if price else None,
                      "minCommitAge": read_uint(registrar, "MIN_COMMITMENT_AGE()(uint64)"),
                      "maxCommitAge": read_uint(registrar, "MAX_COMMITMENT_AGE()(uint64)")}), flush=True)
    if cmd == "check":
        return
    require(signer and output("cast", "wallet", "address", "--account", signer).lower() == owner.lower(),
            "Designated Foundry account mismatch")
    if not avail["available"]:
        state = ens("whois", PARENT)
        require((state["owner"] or "").lower() == owner.lower() and state["kind"] == "v2", "Parent belongs to another account")
    owned = ens("resolver", "deploy", owner)
    resolver = owned["resolver"]
    if not owned["alreadyDeployed"]:
        send_prepared(owned, factory)
    if price:
        private_dir = ROOT / ".env-s5"
        private_dir.mkdir(mode=0o700, exist_ok=True)
        secret_file = private_dir / (owner.lower() + ".commit")
        if not secret_file.exists():
            with os.fdopen(os.open(secret_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as f:
                f.write("0x" + secrets.token_hex(32))
        opts = ("--owner", owner, "--secret", secret_file.read_text(), "--resolver", resolver,
                "--duration", "31536000", "--payment-token", token)
        commit = ens("register", "commit", PARENT, *opts)
        at = read_uint(registrar, "commitmentAt(bytes32)(uint64)", commit["commitment"])
        max_age = read_uint(registrar, "MAX_COMMITMENT_AGE()(uint64)")
        def timestamp():
            return int(output("cast", "block", "latest", "--field", "timestamp", env=env))
        if at == 0 or timestamp() >= at + max_age:
            send_prepared(commit, registrar)
            at = read_uint(registrar, "commitmentAt(bytes32)(uint64)", commit["commitment"])
            require(at > 0, "Commitment missing")
        fee = int(price["total"])
        if balance < fee:
            send(token, output("cast", "calldata", "mint(address,uint256)", owner, str(fee - balance)))
        if read_uint(token, "allowance(address,address)(uint256)", owner, registrar) < fee:
            send(token, output("cast", "calldata", "approve(address,uint256)", registrar, str(fee)))
        min_age = read_uint(registrar, "MIN_COMMITMENT_AGE()(uint64)")
        while timestamp() < at + min_age:
            time.sleep(5)
        send_prepared(ens("register", "reveal", PARENT, *opts), registrar)

    for i, name in enumerate(NAMES):
        state = ens("whois", name)
        require(state["kind"] == "v2" and state["status"] == "REGISTERED" and state["owner"].lower() == owner.lower(),
                f"Unexpected owner of {name}")
        require((state["resolver"] or "").lower() == resolver.lower(), f"Unexpected resolver of {name}")
        if (ens("get", "address", name)["address"] or "").lower() != owner.lower():
            send_prepared(ens("set", "address", name, "--address", owner), resolver)
        if i + 1 == len(NAMES):
            break
        reg = ens("subregistry", "deploy", name, "--deployer", owner)
        subregistry = reg["subregistry"]
        if not reg["alreadySet"]:
            if not reg["alreadyDeployed"]:
                send_prepared(reg, factory)
            send_prepared(ens("subregistry", "set", name, "--registry", subregistry), state["registry"])
        child = NAMES[i+1]
        if ens("whois", child).get("status") != "REGISTERED":
            create = ens("subname", "create", child, "--owner", owner, "--resolver", resolver, "--expiry", str(state["expiry"]))
            send_prepared(create, subregistry)
    if ens("get", "text", NAMES[-1], "--key", "agent-context")["value"] != RECORD:
        send_prepared(ens("set", "text", NAMES[-1], "--key", "agent-context", "--value", RECORD), resolver)
    verify()


if __name__ == "__main__":
    main(*sys.argv[1:])
