"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  bytesToHex,
  encodeFunctionData,
  getAddress,
  isAddress,
  parseEventLogs,
  toEventSelector,
  zeroAddress,
  zeroHash,
  type Address,
} from "viem";
import { parseApplication, type Application } from "../../../agent/src/intake/application";
import { heirloanAbi } from "../../generated/heirloan";
import { client, product } from "../../lib/borrower";
import { money, parseMoney, readAddress } from "../../lib/manage";
import { useManageWallet } from "./Wallet";
import styles from "./manage.module.css";

const diamond = { address: product, abi: heirloanAbi } as const;
const delegationEvent = toEventSelector("DelegationChanged(address,address,bytes32,uint256,uint256)");
type Mode = "new" | "increase" | "reduce";

async function readCredit(sponsor: Address, child?: Address) {
  const block = await client.getBlock();
  const atBlock = { ...diamond, blockNumber: block.number };
  const [parent, limits, selected] = await Promise.all([
    client.readContract({ ...atBlock, functionName: "account", args: [sponsor] }),
    client.readContract({ ...atBlock, functionName: "limits" }),
    child && client.readContract({ ...atBlock, functionName: "account", args: [child] }),
  ]);
  return { sponsor, child, parent, limits, selected };
}

export default function Sponsorship() {
  const { account, busy, revision, send } = useManageWallet();
  const [mode, setMode] = useState<Mode>("new");
  const [packet, setPacket] = useState("");
  const [childInput, setChildInput] = useState("");
  const [amount, setAmount] = useState("");
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readCredit>>>();
  const [readError, setReadError] = useState("");
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState("");
  const [firstConsent, setFirstConsent] = useState<Pick<Application, "account" | "id">>();
  const [checking, setChecking] = useState(false);

  const child = isAddress(childInput.trim()) ? getAddress(childInput.trim()) : undefined;
  const displayed = snapshot?.sponsor === account && snapshot?.child === child ? snapshot : undefined;

  useEffect(() => {
    if (!account) return;
    let current = true;
    void readCredit(account, child).then(
      (result) => {
        if (!current) return;
        setSnapshot(result);
        setReadError("");
      },
      () => {
        if (!current) return;
        setSnapshot(undefined);
        setReadError("Credit balances are unavailable. Check the network and refresh.");
      },
    );
    return () => { current = false; };
  }, [account, child, revision]);

  const reason = !account ? "Connect a Hedera testnet wallet to manage delegations."
    : displayed?.limits.paused && mode !== "reduce" ? "The loss breaker is paused. You can still reduce a delegation."
    : displayed?.selected && mode !== "new" && displayed.selected.parent !== account ? "This wallet does not sponsor the selected child."
    : displayed && mode !== "reduce" && displayed.parent.limit === displayed.parent.debt ? "This wallet has no free credit to delegate."
    : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || busy || checking || reason) return;
    setChecking(true);
    setError("");
    setConfirmed("");
    try {
      const units = parseMoney(amount, mode === "reduce");
      let consent: Application | undefined;
      if (mode === "new") {
        if (packet.length > 8_000) throw Error("The signed consent file is too large.");
        let value: unknown;
        try {
          value = JSON.parse(packet);
        } catch {
          throw Error("Paste the JSON from the applicant’s signed consent download.");
        }
        const block = await client.getBlock();
        consent = await parseApplication(value, { diamond: product, sponsor: account }, Number(block.timestamp));
      }
      const target = consent?.account ?? readAddress(childInput);
      if (target === account) throw Error("You cannot delegate credit to your own wallet.");
      const state = await readCredit(account, target);
      const selected = state.selected!;
      const previous = selected.incoming;
      const application = consent?.id ?? (mode === "reduce" ? zeroHash : bytesToHex(crypto.getRandomValues(new Uint8Array(32))));
      const remaining = mode === "reduce" ? units : previous + units;
      if (mode === "new" && selected.parent !== zeroAddress)
        throw Error("This child already has a sponsor. Increase the existing delegation if it is yours.");
      if (mode !== "new" && selected.parent !== account)
        throw Error("This wallet does not sponsor the selected child.");
      if (mode === "reduce") {
        if (units >= previous) throw Error("Enter a remaining amount below the current delegation.");
        if (previous - units > selected.limit - selected.debt)
          throw Error("The child has debt or delegated credit that prevents this reduction.");
      } else {
        if (state.limits.paused) throw Error("The loss breaker is paused.");
        if (units > state.parent.limit - state.parent.debt)
          throw Error("The amount exceeds this wallet’s free credit.");
        if (remaining > state.limits.edgeCap)
          throw Error("The new delegation exceeds the per-child cap.");
      }
      const data = mode === "reduce"
        ? encodeFunctionData({ abi: heirloanAbi, functionName: "revoke", args: [target, units] })
        : encodeFunctionData({
          abi: heirloanAbi,
          functionName: "sponsor",
          args: [target, units, application, BigInt(consent?.expiry ?? 0), consent?.consent ?? "0x"],
        });
      const receipt = await send({
        data,
        label: mode === "reduce" ? "Reduce delegation" : mode === "new" ? "Create delegation" : "Increase delegation",
        expectedEvent: delegationEvent,
      });
      const matched = parseEventLogs({ abi: heirloanAbi, eventName: "DelegationChanged", logs: receipt.logs })
        .find(({ address, args }) => getAddress(address) === product &&
          getAddress(args.parent) === account && getAddress(args.child) === target &&
          args.applicationId === application &&
          (mode === "reduce" ? args.newAmount === units : args.newAmount - args.oldAmount === units));
      if (!matched) throw Error("The receipt differs from these delegation terms. Refresh the child record before retrying.");
      setChildInput(target);
      if (consent) setFirstConsent({ account: consent.account, id: consent.id });
      setConfirmed("Delegation " + (mode === "reduce" ? "reduced" : "increased") + " to " + money(matched.args.newAmount) + ".");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update delegation.");
    } finally {
      setChecking(false);
    }
  }

  const action = mode === "new" ? "Create delegation" : mode === "increase" ? "Increase delegation" : "Reduce delegation";
  return (
    <section className={styles.panel} aria-labelledby="delegation-heading">
      <h2 id="delegation-heading">Manage a delegation</h2>
      {displayed && (
        <dl className={styles.ledger}>
          <div><dt>Your free credit</dt><dd>{money(displayed.parent.limit - displayed.parent.debt)}</dd></div>
          <div><dt>Per-child cap</dt><dd>{money(displayed.limits.edgeCap)}</dd></div>
          {displayed.selected && <div><dt>Child’s current delegation</dt><dd>{money(displayed.selected.incoming)}</dd></div>}
        </dl>
      )}
      <form onSubmit={submit}>
        <fieldset disabled={busy || checking}>
          <label>Delegation action
            <select value={mode} onChange={(event) => {
              setMode(event.target.value as Mode);
              setAmount("");
              setError("");
              setConfirmed("");
            }}>
              <option value="new">Create a delegation</option>
              <option value="increase">Increase an existing delegation</option>
              <option value="reduce">Reduce an existing delegation</option>
            </select>
          </label>
          {mode === "new" ? (
            <label>Signed consent JSON
              <textarea value={packet} onChange={(event) => setPacket(event.target.value)} rows={4} maxLength={8_000} required />
            </label>
          ) : (
            <label>Child address
              <input value={childInput} onChange={(event) => setChildInput(event.target.value)} maxLength={42} spellCheck={false} autoComplete="off" required />
            </label>
          )}
          <label>{mode === "reduce" ? "Remaining credit (test USDC)" : "Additional credit (test USDC)"}
            <input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" maxLength={79} required />
          </label>
          {mode === "new" && <p className={styles.hint}>Use the applicant’s signed consent for this Diamond and sponsor.</p>}
          <button className={styles.primary} type="submit" disabled={Boolean(reason)}>{checking ? "Checking delegation…" : action}</button>
        </fieldset>
      </form>
      {reason && <p className={styles.hint}>{reason}</p>}
      {readError && <p className={styles.hint}>{readError}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {confirmed && <p role="status">{confirmed}</p>}
      {firstConsent && (
        <p><Link href={"/manage?tab=offers&borrower=" + firstConsent.account + "&application=" + firstConsent.id}>
          Create an offer for this application
        </Link></p>
      )}
    </section>
  );
}
