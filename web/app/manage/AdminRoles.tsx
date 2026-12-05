"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { encodeFunctionData, isHash, toEventSelector, zeroHash, type Address, type Hash } from "viem";
import { heirloanAbi } from "../../generated/heirloan";
import { client, product } from "../../lib/borrower";
import { readAddress } from "../../lib/manage";
import styles from "./manage.module.css";
import { useManageWallet } from "./Wallet";

const diamond = { address: product, abi: heirloanAbi } as const;
const actions = {
  grant: { label: "Grant role", call: "grantRole", event: "RoleGranted(bytes32,address,address)" },
  revoke: { label: "Revoke role", call: "revokeRole", event: "RoleRevoked(bytes32,address,address)" },
  renounce: { label: "Renounce role", call: "renounceRole", event: "RoleRevoked(bytes32,address,address)" },
} as const;
type Action = keyof typeof actions;

async function readMembership(account: Address, role: Hash, target: Address, blockNumber?: bigint) {
  const atBlock = { ...diamond, blockNumber: blockNumber ?? await client.getBlockNumber({ cacheTime: 0 }) };
  const [adminRole, held] = await Promise.all([
    client.readContract({ ...atBlock, functionName: "getRoleAdmin", args: [role] }),
    client.readContract({ ...atBlock, functionName: "hasRole", args: [role, target] }),
  ]);
  const canAdminister = await client.readContract({ ...atBlock, functionName: "hasRole", args: [adminRole, account] });
  return { account, role, target, adminRole, held, canAdminister };
}

export default function AdminRoles() {
  const { account, busy, revision, send } = useManageWallet();
  const [action, setAction] = useState<Action>("grant");
  const [roleInput, setRole] = useState("");
  const [accountInput, setTarget] = useState("");
  const [removal, setRemoval] = useState(false);
  const [checking, setChecking] = useState(false);
  const [membership, setMembership] = useState<Awaited<ReturnType<typeof readMembership>>>();
  const [readError, setReadError] = useState("");
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState("");
  const locked = useRef(false);
  const normalized = roleInput.trim().toLowerCase();
  const role = isHash(normalized) ? normalized : undefined;
  let target: Address | undefined;
  try {
    target = action === "renounce" ? account : readAddress(accountInput);
  } catch {
    // The relation is checked once the address is valid.
  }
  const current = membership && membership.account === account && membership.role === role &&
    membership.target === target ? membership : undefined;

  useEffect(() => {
    if (!account || !role || !target) return;
    let active = true;
    setReadError("");
    void readMembership(account, role, target).then((snapshot) => {
      if (active) setMembership(snapshot);
    }).catch(() => {
      if (active) setReadError("Could not verify current role membership.");
    });
    return () => { active = false; };
  }, [account, role, target, revision]);

  const removalRequired = action === "renounce" || (action === "revoke" && (role === zeroHash || account === target));
  const reason = !account ? "Connect a Hedera testnet wallet."
    : !role ? "Enter a 32-byte role ID."
    : !target ? "Enter the address whose role will change."
    : readError ? readError
    : !current ? "Checking role permissions."
    : action !== "renounce" && !current.canAdminister ? "This wallet does not hold the administrator role for this role."
    : action === "grant" && current.held ? "This account already holds the role."
    : action !== "grant" && !current.held ? "This account does not hold the role."
    : removalRequired && !removal ? "Confirm removal before signing."
    : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || !role || !target || reason || busy || locked.current) return;
    locked.current = true;
    setChecking(true);
    setError("");
    setConfirmed("");
    try {
      const state = await readMembership(account, role, target);
      if (action !== "renounce" && !state.canAdminister)
        throw Error("This wallet does not hold the administrator role for this role.");
      if (state.held === (action === "grant")) throw Error("Role membership changed. Check the account before trying again.");
      const metadata = actions[action];
      const receipt = await send({
        label: metadata.label,
        data: encodeFunctionData({ abi: heirloanAbi, functionName: metadata.call, args: [role, target] }),
        expectedEvent: toEventSelector(metadata.event),
      });
      const after = await readMembership(account, role, target, receipt.blockNumber);
      if (after.held !== (action === "grant")) throw Error("The confirmed membership differs from the submitted change.");
      setMembership(after);
      setRemoval(false);
      setConfirmed(metadata.label + " confirmed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update role membership.");
    } finally {
      locked.current = false;
      setChecking(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="roles-heading">
      <h2 id="roles-heading">Roles</h2>
      {current && (
        <dl className={styles.ledger} aria-live="polite">
          <div><dt>Administrator role</dt><dd>{current.adminRole === zeroHash ? "Default admin" : current.adminRole}</dd></div>
          <div><dt>Account membership</dt><dd>{current.held ? "Role held" : "Role not held"}</dd></div>
        </dl>
      )}
      <form onSubmit={submit}>
        <fieldset disabled={busy || checking}>
          <label>Role action
            <select value={action} onChange={(event) => {
              setAction(event.target.value as Action);
              setRemoval(false);
              setConfirmed("");
              setError("");
            }}>
              {Object.entries(actions).map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
            </select>
          </label>
          <label>Role ID<input value={roleInput} maxLength={66} autoComplete="off" spellCheck={false} required
            onChange={(event) => { setRole(event.target.value); setRemoval(false); }} /></label>
          <p className={styles.hint}>The default admin role is the 32-byte zero value.</p>
          {action === "renounce" ? (
            <p className={styles.hint}>Renouncing removes the role from your connected wallet.</p>
          ) : (
            <label>Role account<input value={accountInput} maxLength={42} autoComplete="off" spellCheck={false} required
              onChange={(event) => { setTarget(event.target.value); setRemoval(false); }} /></label>
          )}
          {removalRequired && (
            <>
              {role === zeroHash && <p className={styles.hint}>Removing the last default admin would permanently leave the Diamond without an administrator.</p>}
              <label><input type="checkbox" checked={removal} onChange={(event) => setRemoval(event.target.checked)} />Confirm role removal</label>
            </>
          )}
          <button className={styles.primary} type="submit" disabled={Boolean(reason)}>
            {checking ? "Checking membership…" : actions[action].label}
          </button>
        </fieldset>
      </form>
      {reason && <p className={styles.hint}>{reason}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {confirmed && <p role="status">{confirmed}</p>}
    </section>
  );
}
