"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  BaseError, ContractFunctionRevertedError, encodeFunctionData, formatUnits,
  maxUint256, maxUint64, toEventSelector, zeroHash, type Address,
} from "viem";
import { heirloanAbi } from "../../generated/heirloan";
import { client, product } from "../../lib/borrower";
import { money, parseMoney, readAddress } from "../../lib/manage";
import styles from "./manage.module.css";
import { useManageWallet } from "./Wallet";

const diamond = { address: product, abi: heirloanAbi } as const;
const actions = {
  limits: { label: "Configure limits", event: "LimitsConfigured(uint256,uint256,uint256,uint64)" },
  reset: { label: "Reset breaker", event: "RiskResumed(address)" },
  schedule: { label: "Configure schedule", event: "ScheduleConfigured(uint64,uint256,uint256)" },
  treasury: { label: "Set premium treasury", event: "PremiumTreasurySet(address)" },
  seed: { label: "Set seed eligibility", event: "SeedConfigured(address,bool)" },
} as const;
type Action = keyof typeof actions;

async function readPolicy(account: Address | undefined, blockNumber?: bigint) {
  const atBlock = { ...diamond, blockNumber: blockNumber ?? await client.getBlockNumber({ cacheTime: 0 }) };
  const [limits, [schedule, treasury], authorized] = await Promise.all([
    client.readContract({ ...atBlock, functionName: "limits" }),
    client.readContract({ ...atBlock, functionName: "scheduleConfig" }),
    account ? client.readContract({ ...atBlock, functionName: "hasRole", args: [zeroHash, account] }) : false,
  ]);
  return { account, limits, schedule, treasury, authorized, blockNumber: atBlock.blockNumber };
}

function seedEligibility(seed: Address, blockNumber?: bigint) {
  return client.readContract({ ...diamond, blockNumber, functionName: "maxDeposit", args: [seed] });
}

function integer(input: string, minimum: bigint, maximum: bigint, label: string) {
  if (!/^\d{1,78}$/.test(input)) throw Error(label + " must be a whole number.");
  const value = BigInt(input);
  if (value < minimum || value > maximum) throw Error(label + " is outside the contract range.");
  return value;
}

export default function AdminPolicy() {
  const { account, busy, revision, send } = useManageWallet();
  const [action, setAction] = useState<Action>("limits");
  const [policy, setPolicy] = useState<Awaited<ReturnType<typeof readPolicy>>>();
  const [refresh, setRefresh] = useState(0);
  const [checking, setChecking] = useState(false);
  const [reset, setReset] = useState({ checked: false, reason: "" });
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [confirmed, setConfirmed] = useState("");
  const [seedInput, setSeedInput] = useState("");
  const [seedState, setSeedState] = useState<{ address: Address; enabled: boolean }>();
  const locked = useRef(false);
  const current = policy?.account === account ? policy : undefined;
  let seed: Address | undefined;
  try {
    if (action === "seed") seed = readAddress(seedInput);
  } catch {
    // Wait until the address is valid before reading the seed state.
  }

  useEffect(() => {
    let active = true;
    setReadError("");
    setReset({ checked: false, reason: "" });
    async function read() {
      const snapshot = await readPolicy(account);
      if (!active) return;
      setPolicy(snapshot);
      if (!account || !snapshot.authorized || !snapshot.limits.paused || action !== "reset") return;
      try {
        await client.simulateContract({ ...diamond, account, functionName: "resetBreaker", blockNumber: snapshot.blockNumber });
        if (active) setReset({ checked: true, reason: "" });
      } catch (cause) {
        const reverted = cause instanceof BaseError && cause.walk(
          (nested) => nested instanceof ContractFunctionRevertedError,
        );
        if (active) setReset({
          checked: true,
          reason: reverted instanceof ContractFunctionRevertedError && reverted.data?.errorName === "BreakerCooldown"
            ? "The loss window has not elapsed."
            : "Could not verify breaker reset eligibility. Refresh the policy.",
        });
      }
    }
    void read().catch(() => {
      if (active) setReadError("The current policy is unavailable. Refresh before submitting.");
    });
    return () => { active = false; };
  }, [account, action, refresh, revision]);

  useEffect(() => {
    if (!seed) return;
    let active = true;
    const address = seed;
    void seedEligibility(address).then((capacity) => {
      if (active) setSeedState({ address, enabled: capacity > 0n });
    }).catch(() => { if (active) setSeedState(undefined); });
    return () => { active = false; };
  }, [seed, revision]);

  const reason = !account ? "Connect a Hedera testnet wallet."
    : readError ? readError
    : !current ? "Checking the connected wallet’s permissions."
    : !current.authorized ? "This wallet does not hold the default admin role."
    : action === "limits" && current.limits.paused ? "Reset the loss breaker before changing limits."
    : action === "reset" && !current.limits.paused ? "The loss breaker is open."
    : action === "reset" ? reset.reason || (!reset.checked ? "Checking the loss window." : "")
    : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || busy || reason || locked.current) return;
    locked.current = true;
    setChecking(true);
    setError("");
    setConfirmed("");
    const values = new FormData(event.currentTarget);
    const input = (key: string) => String(values.get(key) ?? "");
    try {
      const latest = await readPolicy(account);
      if (!latest.authorized) throw Error("This wallet does not hold the default admin role.");
      const metadata = actions[action];
      let result: (state: Awaited<ReturnType<typeof readPolicy>>) => boolean | Promise<boolean>;
      let data;
      switch (action) {
        case "limits": {
          const edge = parseMoney(input("edge"));
          const daily = parseMoney(input("daily"));
          const loss = parseMoney(input("loss"));
          const window = integer(input("window"), 1n, (1n << 48n) - 1n, "Loss window");
          data = encodeFunctionData({ abi: heirloanAbi, functionName: "configureLimits", args: [edge, daily, loss, window] });
          result = ({ limits }) => limits.edgeCap === edge && limits.dailyCap === daily && limits.lossThreshold === loss && limits.window === window;
          break;
        }
        case "reset":
          data = encodeFunctionData({ abi: heirloanAbi, functionName: "resetBreaker" });
          result = ({ limits }) => !limits.paused;
          break;
        case "schedule": {
          const margin = integer(input("margin"), 8n, maxUint64, "Schedule margin");
          const gas = integer(input("gas"), 1n, 15_000_000n, "Schedule gas limit");
          const reserve = integer(input("reserve"), 1n, maxUint256, "Schedule reserve");
          data = encodeFunctionData({ abi: heirloanAbi, functionName: "configureSchedule", args: [margin, gas, reserve] });
          result = ({ schedule }) => schedule.margin === margin && schedule.gasLimit === gas && schedule.reserve === reserve;
          break;
        }
        case "treasury": {
          const treasury = readAddress(input("treasury"));
          if (treasury === product) throw Error("Choose a treasury outside the Diamond.");
          data = encodeFunctionData({ abi: heirloanAbi, functionName: "setPremiumTreasury", args: [treasury] });
          result = (record) => record.treasury === treasury;
          break;
        }
        case "seed": {
          const seed = readAddress(input("seed"));
          if (seed === product) throw Error("Choose a seed outside the Diamond.");
          const enabled = values.has("enabled");
          data = encodeFunctionData({ abi: heirloanAbi, functionName: "setSeed", args: [seed, enabled] });
          result = async ({ blockNumber }) => {
            const cap = await seedEligibility(seed, blockNumber);
            setSeedState({ address: seed, enabled: cap > 0n });
            return (cap > 0n) === enabled;
          };
          break;
        }
      }
      const receipt = await send({ data, label: metadata.label, expectedEvent: toEventSelector(metadata.event) });
      const state = await readPolicy(account, receipt.blockNumber);
      if (!await result(state)) throw Error("The confirmed policy state differs from the submitted change.");
      setPolicy(state);
      setConfirmed(metadata.label + " confirmed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update policy.");
    } finally {
      locked.current = false;
      setChecking(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="policy-heading">
      <h2 id="policy-heading">Policy and seeds</h2>
      <form onSubmit={submit}>
        <label>Policy action
          <select value={action} disabled={busy || checking} onChange={(event) => {
            setAction(event.target.value as Action);
            setError("");
            setConfirmed("");
          }}>
            {Object.entries(actions).map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
          </select>
        </label>
        {current && (action === "limits" || action === "reset") && (
          <dl className={styles.ledger} aria-live="polite">
            <div><dt>Per-child cap</dt><dd>{money(current.limits.edgeCap)}</dd></div>
            <div><dt>Daily cap</dt><dd>{money(current.limits.dailyCap)}</dd></div>
            <div><dt>Loss threshold</dt><dd>{money(current.limits.lossThreshold)}</dd></div>
            <div><dt>Loss window</dt><dd>{String(current.limits.window)} seconds</dd></div>
            <div><dt>Loss breaker</dt><dd>{current.limits.paused ? "Paused" : "Open"}</dd></div>
          </dl>
        )}
        {current && (action === "schedule" || action === "treasury") && (
          <dl className={styles.ledger} aria-live="polite">
            <div><dt>Schedule margin</dt><dd>{String(current.schedule.margin)} seconds</dd></div>
            <div><dt>Gas limit</dt><dd>{String(current.schedule.gasLimit)}</dd></div>
            <div><dt>Schedule reserve</dt><dd>{formatUnits(current.schedule.reserve, 8)} HBAR</dd></div>
            <div><dt>Premium treasury</dt><dd>{current.treasury}</dd></div>
          </dl>
        )}
        <fieldset key={action} disabled={busy || checking || !current?.authorized}>
          {action === "limits" && (
            <div className={styles.fields}>
              <label>Per-child cap (test USDC)<input name="edge" inputMode="decimal" maxLength={79} required /></label>
              <label>Daily cap (test USDC)<input name="daily" inputMode="decimal" maxLength={79} required /></label>
              <label>Loss threshold (test USDC)<input name="loss" inputMode="decimal" maxLength={79} required /></label>
              <label>Loss window (seconds)<input name="window" inputMode="numeric" maxLength={15} required /></label>
            </div>
          )}
          {action === "schedule" && (
            <>
              <p className={styles.hint}>Existing offers keep their original schedule terms.</p>
              <div className={styles.fields}>
                <label>Schedule margin (seconds)<input name="margin" inputMode="numeric" maxLength={20} required /></label>
                <label>Schedule gas limit<input name="gas" inputMode="numeric" maxLength={8} required /></label>
                <label>Schedule reserve (tinybars)<input name="reserve" inputMode="numeric" maxLength={78} required /></label>
              </div>
            </>
          )}
          {action === "treasury" && (
            <label>Premium treasury address<input name="treasury" maxLength={42} autoComplete="off" spellCheck={false} required /></label>
          )}
          {action === "seed" && (
            <>
              <label>Seed address<input name="seed" value={seedInput} onChange={(event) => setSeedInput(event.target.value)} maxLength={42} autoComplete="off" spellCheck={false} required /></label>
              {seed && seedState?.address === seed && <p className={styles.hint}>Deposits {seedState.enabled ? "enabled" : "disabled"} for this address.</p>}
              <label><input name="enabled" type="checkbox" defaultChecked />Allow deposits to this seed</label>
            </>
          )}
          <button type="submit" className={styles.primary} disabled={Boolean(reason)}>
            {checking ? "Checking policy…" : actions[action].label}
          </button>
        </fieldset>
        {action === "reset" && (
          <button type="button" className={styles.secondary} disabled={busy || checking}
            onClick={() => { setReset({ checked: false, reason: "" }); setRefresh((value) => value + 1); }}>
            Refresh policy
          </button>
        )}
      </form>
      {reason && <p className={styles.hint}>{reason}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {confirmed && <p role="status">{confirmed}</p>}
    </section>
  );
}
