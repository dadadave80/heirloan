import manifest from "../docs/replay/ens-activation-receipts.json";
import { getAddress, id, type JsonRpcProvider } from "ethers";
import conservation from "../docs/replay/conservation-testnet.json";
import { verifyActivationReceipt } from "./activation-receipt";
import { check } from "./fixture-transactions";
import { fields, type Retrieve } from "./schedule-evidence";

const recipients = conservation.receipts.map((r) => getAddress(r.child));
const maximumDebit = 3309265100n * 10n ** 10n;
type Verified = Awaited<ReturnType<typeof verifyActivationReceipt>>;

// Hash financial fields shared by the group lookup and the independent hbar1 account history.
// An absent or changed monetary field makes the row chargeable.
export function nativeRowFingerprint(value: unknown) {
  const r = fields(value);
  return id(
    JSON.stringify([
      r.transaction_id,
      r.transaction_hash,
      r.consensus_timestamp,
      r.nonce,
      r.name,
      r.entity_id,
      r.result,
      r.scheduled,
      r.charged_tx_fee,
      r.transfers,
      r.token_transfers,
      r.nft_transfers,
      r.assessed_custom_fees,
      r.staking_reward_transfers,
    ]),
  );
}
export function confirmedActivationRows(proofs: Verified[], height: number) {
  const seenHash = new Set<string>(),
    seenNonce = new Set<number>(),
    fingerprints = new Set<string>();
  let sum = 0n;
  for (const p of proofs) {
    if (p.block > height) continue;
    if (
      p.block <= 43956387 ||
      !Number.isSafeInteger(p.nonce) ||
      p.nonce < 411 ||
      seenHash.has(p.hash) ||
      seenNonce.has(p.nonce) ||
      p.debitWei <= 0n ||
      p.debitWei > 165463255n * 10n ** 10n
    )
      return new Set<string>();
    seenHash.add(p.hash);
    seenNonce.add(p.nonce);
    sum += p.debitWei;
    if (sum > maximumDebit || seenHash.size > 20) return new Set<string>();
    for (const t of p.rows) {
      const fingerprint = nativeRowFingerprint(t);
      if (fingerprints.has(fingerprint)) return new Set<string>();
      fingerprints.add(fingerprint);
    }
  }
  return fingerprints;
}
export async function activationExclusions(
  rpc: JsonRpcProvider,
  load: Retrieve,
  height: number,
  stageRecipients: readonly string[],
) {
  check(
    manifest.length === 20 &&
      recipients.length === 20 &&
      id(recipients.map((a) => a.toLowerCase()).join(",")) ===
        "0x2bde289ddae6db7c856f9f150459a60d2fb5116c94b36aff9c9347543b40191e",
    "Unexpected conservation aliases",
  );
  const proofs: Verified[] = [];
  for (let i = 0; i < recipients.length; i += 3) {
    const group = await Promise.all(
      recipients.slice(i, i + 3).map(async (alias, j) => {
        if (
          stageRecipients.some((a) => a.toLowerCase() === alias.toLowerCase())
        )
          return;
        const index = i + j;
        try {
          const candidate = manifest[index];
          return await verifyActivationReceipt(
            index,
            candidate,
            alias,
            rpc,
            load,
          );
        } catch {
          console.warn(
            "Unverified ENS activation remains in the funding scan:",
            index,
          );
        }
      }),
    );
    for (const p of group) if (p) proofs.push(p);
  }
  return confirmedActivationRows(proofs, height);
}
