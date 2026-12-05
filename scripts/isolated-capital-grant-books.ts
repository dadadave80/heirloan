// Read-only verification of the capital contribution that preceded the isolated deposit.
import { Interface, getAddress } from "ethers";
import {
  isolatedCapitalGrant,
  isolatedCapitalGrantBooks,
} from "../agent/src/books";
import { checkUSDC, txGroup } from "./fixture-default-books";
import { actualNativeFee, verifyNativeSender } from "./fund-isolated-deposit";
import { check, TINY } from "./fixture-transactions";
import { preview } from "./publish-verified-books";

export async function verifiedIsolatedGrant() {
  const { result, parent, group } = await txGroup(isolatedCapitalGrant.hash);
  const [fee, grant] = isolatedCapitalGrant.lines;
  const transfer = new Interface(["function transfer(address,uint256)"]);
  check(
    result.block_number === 43956300 &&
      result.amount === 0 &&
      getAddress(result.to) ===
        getAddress("0x0000000000000000000000000000000000068cda") &&
      result.function_parameters ===
        transfer.encodeFunctionData("transfer", [
          "0x27948195325941D2Cb528c075338335EdF02c79C",
          grant.amount,
        ]),
    "Different isolated grant call",
  );
  verifyNativeSender(result.from, isolatedCapitalGrant.payer);
  const row = checkUSDC(
    group,
    isolatedCapitalGrant.payer,
    grant.seller,
    grant.amount,
  );
  check(
    parent.transaction_id === isolatedCapitalGrant.transactionId &&
      parent.consensus_timestamp === fee.timestamp &&
      parent.charged_tx_fee === fee.amount &&
      row.consensus_timestamp === grant.timestamp &&
      row.nonce === grant.nonce &&
      actualNativeFee(group, BigInt(fee.amount) * TINY) === BigInt(fee.amount),
    "Different isolated grant receipts",
  );
  return isolatedCapitalGrantBooks();
}
if (import.meta.main) {
  check(
    process.argv.length === 3 && process.argv[2] === "--verify",
    "Use --verify",
  );
  const records = await verifiedIsolatedGrant();
  const seen = await preview(records);
  console.log(
    JSON.stringify({
      records,
      previouslyPosted: records.filter((r) => seen.has(r.id)).length,
    }),
  );
}
