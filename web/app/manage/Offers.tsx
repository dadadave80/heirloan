"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { encodeFunctionData, getAddress, isAddress, maxUint64, parseEventLogs, toEventSelector, zeroAddress, zeroHash, type Address, type Hex } from "viem";
import { hashPattern } from "../../../agent/src/intake/application";
import { heirloanAbi } from "../../generated/heirloan";
import { client, product } from "../../lib/borrower";
import { money, parseMoney, readAddress } from "../../lib/manage";
import { useManageWallet } from "./Wallet";
import styles from "./manage.module.css";

const diamond = { address: product, abi: heirloanAbi } as const;
const offerEvent = toEventSelector("Offered(uint256,address,address,bytes32,uint256,uint64,uint256,uint64)");

function whole(input: string, label: string) {
  if (!/^[1-9]\d{0,19}$/.test(input) || BigInt(input) > maxUint64)
    throw Error("Enter a positive whole number for " + label + ".");
  return BigInt(input);
}

async function readOfferCapacity(borrower: Address, blockNumber: bigint) {
  const atBlock = { ...diamond, blockNumber };
  const [child, policy, [schedule, treasury]] = await Promise.all([
    client.readContract({ ...atBlock, functionName: "account", args: [borrower] }),
    client.readContract({ ...atBlock, functionName: "limits" }),
    client.readContract({ ...atBlock, functionName: "scheduleConfig" }),
  ]);
  return { child, policy, schedule, treasury };
}

export default function Offers({ initialBorrower = "", initialApplicationId = "" }: {
  initialBorrower?: string;
  initialApplicationId?: string;
}) {
  const { account, busy, revision, send } = useManageWallet();
  const [borrowerInput, setBorrower] = useState(initialBorrower);
  const [applicationInput, setApplication] = useState(initialApplicationId);
  const [principalInput, setPrincipal] = useState("");
  const [interestInput, setInterest] = useState("");
  const [termInput, setTerm] = useState("7200");
  const [validityInput, setValidity] = useState("60");
  const [facts, setFacts] = useState<{ borrower: Address; state: Awaited<ReturnType<typeof readOfferCapacity>> }>();
  const [last, setLast] = useState<{ id: bigint; principal: bigint }>();
  const [readError, setReadError] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const borrower = isAddress(borrowerInput.trim()) ? getAddress(borrowerInput.trim()) : undefined;

  useEffect(() => {
    if (!borrower || !account) return;
    let current = true;
    void client.getBlock().then((block) => readOfferCapacity(borrower, block.number)).then(
      (state) => {
        if (!current) return;
        setFacts({ borrower, state });
        setReadError("");
      },
      () => {
        if (!current) return;
        setFacts(undefined);
        setReadError("Borrower capacity is unavailable. Check the network and refresh.");
      },
    );
    return () => { current = false; };
  }, [account, borrower, revision]);

  const displayed = facts?.borrower === borrower ? facts?.state : undefined;
  const reason = !account ? "Connect a Hedera testnet wallet to create offers."
    : displayed?.policy.paused ? "The loss breaker is paused."
    : displayed && displayed.child.parent !== account && (borrower !== account || displayed.child.parent !== zeroAddress)
      ? "Only this borrower’s direct sponsor or the seed using its own account can create the offer."
      : displayed && displayed.child.limit === displayed.child.debt ? "The borrower has no free credit."
      : displayed && (!displayed.schedule.reserve || displayed.treasury === zeroAddress) ? "The schedule reserve or treasury is not configured."
      : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || busy || checking || reason) return;
    setChecking(true);
    setError("");
    setLast(undefined);
    try {
      const address = readAddress(borrowerInput);
      const application = applicationInput.trim().toLowerCase();
      if (!hashPattern.test(application) || application === zeroHash)
        throw Error("Enter a nonzero application ID with 32 bytes.");
      const principal = parseMoney(principalInput);
      const premium = parseMoney(interestInput);
      const term = whole(termInput, "term");
      const validity = whole(validityInput, "offer validity");
      const block = await client.getBlock();
      const expires = block.timestamp + validity * 60n;
      if (expires > maxUint64) throw Error("The offer validity is too long.");
      const state = await readOfferCapacity(address, block.number);
      if (state.policy.paused) throw Error("The loss breaker is paused.");
      if (state.child.parent !== account && (address !== account || state.child.parent !== zeroAddress))
        throw Error("Select the borrower’s direct sponsor or the borrower’s own seed wallet.");
      if (principal > state.child.limit - state.child.debt)
        throw Error("The principal exceeds the borrower’s free credit.");
      if (!state.schedule.reserve || state.treasury === zeroAddress)
        throw Error("The schedule reserve or treasury is not configured.");
      const receipt = await send({
        data: encodeFunctionData({
          abi: heirloanAbi,
          functionName: "offer",
          args: [address, principal, term, premium, expires, application as Hex],
        }),
        label: "Create offer",
        expectedEvent: offerEvent,
      });
      const matched = parseEventLogs({ abi: heirloanAbi, eventName: "Offered", logs: receipt.logs })
        .find(({ address: emitter, args }) => getAddress(emitter) === product &&
          getAddress(args.borrower) === address && getAddress(args.sponsor) === account &&
          args.applicationId === application && args.principal === principal &&
          args.interest === premium && args.term === term && args.expiresAt === expires);
      if (!matched) throw Error("The receipt does not match these offer terms. Check its transaction before retrying.");
      const { offerId } = matched.args;
      const onChain = await client.readContract({
        ...diamond, blockNumber: receipt.blockNumber, functionName: "offerTerms", args: [offerId],
      });
      if (getAddress(onChain.borrower) !== address || onChain.applicationId !== application)
        throw Error("The chain did not return the offer from this receipt.");
      setLast({ id: offerId, principal: onChain.principal });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create offer.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="offer-heading">
      <h2 id="offer-heading">Create a credit offer</h2>
      {displayed && (
        <dl className={styles.ledger}>
          <div><dt>Borrower’s free credit</dt><dd>{money(displayed.child.limit - displayed.child.debt)}</dd></div>
        </dl>
      )}
      <form onSubmit={submit}>
        <fieldset disabled={busy || checking}>
          <label>Borrower address
            <input value={borrowerInput} onChange={(event) => setBorrower(event.target.value)} maxLength={42} spellCheck={false} autoComplete="off" required />
          </label>
          <label>Application ID
            <input value={applicationInput} onChange={(event) => setApplication(event.target.value)} maxLength={66} spellCheck={false} autoComplete="off" required />
          </label>
          <div className={styles.fields}>
            <label>Principal (test USDC)
              <input value={principalInput} onChange={(event) => setPrincipal(event.target.value)} inputMode="decimal" maxLength={79} required />
            </label>
            <label>Premium (test USDC)
              <input value={interestInput} onChange={(event) => setInterest(event.target.value)} inputMode="decimal" maxLength={79} required />
            </label>
            <label>Term (seconds)
              <input value={termInput} onChange={(event) => setTerm(event.target.value)} inputMode="numeric" maxLength={20} required />
            </label>
            <label>Offer validity (minutes)
              <input value={validityInput} onChange={(event) => setValidity(event.target.value)} inputMode="numeric" maxLength={20} required />
            </label>
          </div>
          <button className={styles.primary} type="submit" disabled={Boolean(reason)}>{checking ? "Checking offer…" : "Create offer"}</button>
        </fieldset>
      </form>
      {reason && <p className={styles.hint}>{reason}</p>}
      {readError && <p className={styles.hint}>{readError}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {last && (
        <div role="status">
          <p>Offer {String(last.id)} confirmed for {money(last.principal)}. The schedule reserve still needs funding.</p>
          <div className={styles.actions}>
            <a href={"/borrow/offer/" + last.id}>View offer {String(last.id)}</a>
            <Link href={"/manage?tab=funding&offer=" + last.id}>Fund this offer</Link>
          </div>
        </div>
      )}
    </section>
  );
}
