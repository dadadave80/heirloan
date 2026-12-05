"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  BaseError, encodeFunctionData, getAddress, keccak256, toEventSelector, zeroAddress,
  zeroHash, type Address, type Hex,
} from "viem";
import { heirloanAbi } from "../../generated/heirloan";
import { client, product } from "../../lib/borrower";
import { readAddress } from "../../lib/manage";
import { useManageWallet } from "./Wallet";
import styles from "./manage.module.css";

const diamond = { address: product, abi: heirloanAbi } as const;
const upgradeEvent = toEventSelector("AdminUpgradeExecuted(address,uint256,address)");
const actionNames = ["Add", "Replace", "Remove"] as const;
type FacetCut = { action: 0 | 1 | 2; facetAddress: Address; functionSelectors: Hex[] };
type Routes = Map<Hex, Address>;

function parseCut(source: string): FacetCut[] {
  if (source.length > 65_536) throw Error("The cut JSON is too large.");
  const input: unknown = JSON.parse(source);
  if (!Array.isArray(input)) throw Error("Enter a JSON array of facet cuts.");
  const seen = new Set<string>();
  return input.map((item): FacetCut => {
    if (!item || typeof item !== "object" ||
        Object.keys(item).sort().join(",") !== "action,facetAddress,functionSelectors")
      throw Error("Each cut must contain action, facetAddress and functionSelectors.");
    const { action, facetAddress: inputAddress, functionSelectors } = item;
    if (action !== 0 && action !== 1 && action !== 2)
      throw Error("Use action 0 to add, 1 to replace, or 2 to remove.");
    if (typeof inputAddress !== "string")
      throw Error("Enter a facet address for every cut.");
    const facetAddress = getAddress(inputAddress);
    if ((action === 2) !== (facetAddress === zeroAddress))
      throw Error("Use the zero address only when removing selectors.");
    if (facetAddress === product)
      throw Error("The Diamond cannot serve as its own facet.");
    if (!Array.isArray(functionSelectors) || !functionSelectors.length)
      throw Error("Every cut must include at least one selector.");
    const selectors = functionSelectors.map((selector) => {
      if (typeof selector !== "string" || !/^0x[0-9a-fA-F]{8}$/.test(selector))
        throw Error("Each selector must contain exactly four bytes.");
      const normalized = selector.toLowerCase() as Hex;
      if (seen.has(normalized)) throw Error("Duplicate selector " + normalized + ".");
      seen.add(normalized);
      return normalized;
    });
    return { action, facetAddress, functionSelectors: selectors };
  });
}

async function readRoutes(blockNumber: bigint): Promise<Routes> {
  const facets = await client.readContract({ ...diamond, functionName: "facets", blockNumber });
  return new Map(facets.flatMap((facet) => facet.functionSelectors.map(
    (selector) => [selector.toLowerCase() as Hex, getAddress(facet.facetAddress)] as const,
  )));
}

async function getReview(cuts: FacetCut[], init: Address, calldata: Hex, account: Address) {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const [routes, admin] = await Promise.all([
    readRoutes(blockNumber),
    client.readContract({ ...diamond, functionName: "hasRole", args: [zeroHash, account], blockNumber }),
  ]);
  if (!admin) throw Error("The connected wallet does not hold the default admin role.");

  const changes = cuts.flatMap((cut) => cut.functionSelectors.map((selector) => {
    const current = routes.get(selector) ?? zeroAddress;
    if (cut.action === 0 && current !== zeroAddress)
      throw Error(selector + " already has a facet. Use replace.");
    if (cut.action !== 0 && current === zeroAddress)
      throw Error(selector + " has no facet to " + actionNames[cut.action].toLowerCase() + ".");
    if (cut.action === 1 && current === cut.facetAddress)
      throw Error(selector + " already points to the requested facet.");
    return { selector, action: cut.action, current, requested: cut.facetAddress };
  }));

  const destinations = new Set(cuts.map((cut) => cut.facetAddress));
  if (init !== zeroAddress) destinations.add(init);
  destinations.delete(zeroAddress);
  const fingerprints = await Promise.all([...destinations].map(async (address) => {
    const code = await client.getCode({ address, blockNumber });
    if (!code || code === "0x") throw Error(address + " has no deployed code.");
    return keccak256(code);
  }));
  await client.simulateContract({
    ...diamond, account, functionName: "diamondCut", args: [cuts, init, calldata], blockNumber,
  });
  return { account, blockNumber, routes, changes, fingerprints, cuts, init, calldata };
}

type Review = Awaited<ReturnType<typeof getReview>>;

function failure(error: unknown) {
  if (error instanceof BaseError) return error.shortMessage;
  if (error instanceof SyntaxError) return "Enter valid facet cut JSON.";
  return error instanceof Error ? error.message : "The upgrade could not be verified.";
}

const displayAddress = (address: Address) => address === zeroAddress ? "Unrouted" : address;

export default function AdminUpgrade() {
  const { account, busy, revision, send } = useManageWallet();
  const [authority, setAuthority] = useState<{ account: Address; allowed: boolean | null }>();
  const [json, setJson] = useState("[]");
  const [initAddress, setInitAddress] = useState("");
  const [initData, setInitData] = useState("");
  const [preview, setPreview] = useState<Review>();
  const [confirmation, setConfirmation] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const allowed = authority?.account === account && authority?.allowed === true;
  const reviewed = preview && preview.account === account && allowed ? preview : undefined;

  useEffect(() => {
    if (!account) return;
    let current = true;
    void client.readContract({
      ...diamond, functionName: "hasRole", args: [zeroHash, account],
    }).then(
      (allowed) => { if (current) setAuthority({ account, allowed }); },
      () => { if (current) setAuthority({ account, allowed: null }); },
    );
    return () => { current = false; };
  }, [account, revision]);

  function clearReview() {
    setPreview(undefined);
    setConfirmation("");
    setError("");
    setResult("");
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || !allowed || busy || working) return;
    clearReview();
    setWorking(true);
    try {
      const cuts = parseCut(json);
      const init = !initAddress.trim() || initAddress.trim().toLowerCase() === zeroAddress
        ? zeroAddress : readAddress(initAddress);
      const data = initData.trim().toLowerCase() || "0x";
      if (!/^0x(?:[0-9a-f]{2})*$/.test(data) || data.length > 65_536)
        throw Error("Enter complete hex bytes for initializer calldata.");
      if (init === zeroAddress && data !== "0x")
        throw Error("Calldata requires a nonzero initializer address.");
      if (!cuts.length && init === zeroAddress)
        throw Error("Enter at least one selector change or an initializer.");
      setPreview(await getReview(cuts, init, data as Hex, account));
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setWorking(false);
    }
  }

  async function apply() {
    if (!reviewed || !account || confirmation !== "UPGRADE" || busy || working) return;
    setWorking(true);
    setError("");
    try {
      const { cuts, init, calldata } = reviewed;
      const fresh = await getReview(cuts, init, calldata, account);
      if (fresh.routes.size !== reviewed.routes.size || [...fresh.routes].some(
        ([selector, address]) => reviewed.routes.get(selector) !== address,
      ) || fresh.fingerprints.some((hash, index) => hash !== reviewed.fingerprints[index])) {
        clearReview();
        throw Error("Diamond state or target bytecode changed since review. Review the upgrade again.");
      }
      const receipt = await send({
        label: "Diamond upgrade",
        data: encodeFunctionData({ abi: heirloanAbi, functionName: "diamondCut", args: [cuts, init, calldata] }),
        expectedEvent: upgradeEvent,
      });
      clearReview();
      setResult("Upgrade mined. Checking the selector routes.");
      try {
        const latest = await readRoutes(receipt.blockNumber);
        const requested = new Map(reviewed.routes);
        for (const change of reviewed.changes) {
          if (change.requested === zeroAddress) requested.delete(change.selector);
          else requested.set(change.selector, change.requested);
        }
        if (latest.size !== requested.size || [...requested].some(([selector, destination]) => latest.get(selector) !== destination)) {
          setResult("Upgrade mined with selector routes that differ from the reviewed cut. Check the receipt.");
        } else {
          setResult("Upgrade verified on chain.");
        }
      } catch {
        setResult("Upgrade mined. The selector routes could not be read from this Diamond.");
      }
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setWorking(false);
    }
  }

  const authorization = !account ? "Connect an admin wallet on Hedera testnet."
    : authority?.account !== account ? "Checking the default admin role…"
    : authority.allowed === null ? "Could not verify the default admin role."
    : allowed ? "Connected wallet holds the default admin role."
    : "The connected wallet does not hold the default admin role.";

  return (
    <section className={styles.panel} aria-labelledby="admin-upgrade-heading">
      <h2 id="admin-upgrade-heading">Diamond upgrade</h2>
      <p className={styles.hint} role="status">{authorization}</p>
      <form onSubmit={review}>
        <fieldset disabled={busy || working || !allowed}>
          <label>Diamond cut JSON
            <textarea value={json} maxLength={65_536} rows={5} autoComplete="off" spellCheck={false}
              onChange={(event) => { setJson(event.target.value); clearReview(); }} required />
          </label>
          <p className={styles.hint}>
            Each item takes action, facetAddress, and functionSelectors. Use 0 to add, 1 to replace, and 2 to remove.
          </p>
          <div className={styles.fields}>
            <label>Initializer address
              <input value={initAddress} maxLength={42} autoComplete="off" spellCheck={false}
                onChange={(event) => { setInitAddress(event.target.value); clearReview(); }} />
            </label>
            <label>Initializer calldata
              <input value={initData} maxLength={65_536} autoComplete="off" spellCheck={false}
                onChange={(event) => { setInitData(event.target.value); clearReview(); }} />
            </label>
          </div>
          <button className={styles.secondary} type="submit">Review upgrade</button>
        </fieldset>
      </form>
      {reviewed && (
        <section className={styles.upgradeReview} aria-label="Review Diamond upgrade">
        <fieldset disabled={busy || working}>
          <h3>Confirm Diamond cut</h3>
          <dl className={styles.ledger}>
            <div><dt>Hedera testnet Diamond</dt><dd>{product}</dd></div>
            <div><dt>Reviewed at block</dt><dd>{reviewed.blockNumber.toString()}</dd></div>
            <div><dt>Initializer target</dt><dd>{reviewed.init}</dd></div>
            <div><dt>Initializer calldata</dt><dd>{reviewed.calldata}</dd></div>
          </dl>
          {reviewed.changes.length > 0 && (
            <div className={styles.upgradeTable} role="region" aria-label="Selector route table" tabIndex={0}>
            <table aria-label="Reviewed selector routes">
              <thead><tr><th scope="col">Selector</th><th scope="col">Action</th><th scope="col">Current facet</th><th scope="col">Requested facet</th></tr></thead>
              <tbody>{reviewed.changes.map(({ selector, action, current, requested }) => (
                <tr key={selector}><th scope="row">{selector}</th><td>{actionNames[action]}</td>
                  <td>{displayAddress(current)}</td><td>{displayAddress(requested)}</td></tr>
              ))}</tbody>
            </table>
            </div>
          )}
          {reviewed.init !== zeroAddress &&
            <p className={styles.hint}>The initializer runs with access to Diamond storage and can make additional changes.</p>}
          <label>Type UPGRADE to confirm
            <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)}
              maxLength={7} autoComplete="off" spellCheck={false} />
          </label>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={clearReview}>Cancel review</button>
            <button type="button" className={styles.primary} disabled={confirmation !== "UPGRADE"} onClick={apply}>Apply upgrade</button>
          </div>
        </fieldset>
        </section>
      )}
      {working && <p role="status">Verifying the Diamond upgrade…</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {result && <p role="status">{result}</p>}
    </section>
  );
}
