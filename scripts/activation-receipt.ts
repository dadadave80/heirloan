// Identify one authorized, separately funded native-ID activation before excluding its ledger rows.
import { formatEther, getAddress, toBeHex, type JsonRpcProvider } from "ethers";
import { ADMIN, ADMIN_ID } from "./fixture-admin";
import { check, TINY } from "./fixture-transactions";
import {
  fields,
  nativeDigest,
  rows,
  text,
  type Retrieve,
} from "./schedule-evidence";

const feeLimit = 165463254n * TINY;
const quoteBlock = 43_956_387;
const consensus = /^\d{10}\.\d{9}$/;
const accountId = /^0\.0\.[1-9]\d*$/;
const txHash = /^0x[0-9a-f]{64}$/;
const nominalAdmin = toBeHex(BigInt(ADMIN_ID.split(".")[2]!), 20);

async function verifyAccount(id: string, alias: string, load: Retrieve) {
  for (const key of [id, alias]) {
    const info = fields(await load("/accounts/" + key));
    check(
      info.account === id &&
        info.deleted === false &&
        getAddress(String(info.evm_address)) === alias,
      "Activation account ID and alias disagree",
    );
  }
}

function verifyNativeRows(
  group: Record<string, unknown>[],
  candidate: Record<string, unknown>,
  recipientId: string,
  signedFee: bigint,
) {
  const parent = group.find((row) => row.nonce === 0);
  const child = group.find((row) => row.nonce === 1);
  check(
    group.length === 2 && parent && child,
    "Unexpected activation native group",
  );
  check(
    parent.name === "ETHEREUMTRANSACTION" &&
      child.name === "CRYPTOCREATEACCOUNT" &&
      parent.parent_consensus_timestamp === null &&
      child.parent_consensus_timestamp === parent.consensus_timestamp &&
      parent.consensus_timestamp === candidate.timestamp &&
      child.consensus_timestamp === candidate.creationTimestamp &&
      String(child.consensus_timestamp) > String(parent.consensus_timestamp) &&
      parent.transaction_hash === candidate.nativeParentHash &&
      child.transaction_hash === candidate.nativeCreateHash &&
      parent.transaction_hash !== child.transaction_hash,
    "Activation native parent or creation changed",
  );
  const fee = parent.charged_tx_fee;
  check(
    typeof fee === "number" &&
      Number.isSafeInteger(fee) &&
      fee > 0 &&
      BigInt(fee) * TINY <= signedFee,
    "Activation actual fee exceeds signed ceiling",
  );
  for (const row of group) {
    check(
      row.transaction_id === candidate.nativeTransactionId &&
        row.entity_id === recipientId &&
        row.scheduled === false &&
        row.result === "SUCCESS" &&
        rows(row.token_transfers).length === 0 &&
        rows(row.nft_transfers).length === 0 &&
        rows(row.staking_reward_transfers).length === 0 &&
        (row.assessed_custom_fees == null ||
          rows(row.assessed_custom_fees).length === 0),
      "Unexpected activation transaction or asset",
    );
  }
  const legs = rows(parent.transfers).map(fields);
  const exactLeg = (account: string, amount: number) =>
    legs.some(
      (leg) =>
        leg.account === account &&
        leg.amount === amount &&
        leg.is_approval === false,
    );
  check(
    legs.length === 3 &&
      exactLeg(ADMIN_ID, -fee - 1) &&
      exactLeg(recipientId, 1) &&
      exactLeg("0.0.802", fee) &&
      child.charged_tx_fee === 0 &&
      rows(child.transfers).length === 0,
    "Unexpected activation native funding legs",
  );
  const debitWei = (BigInt(fee) + 1n) * TINY;
  check(
    candidate.debitWei === debitWei.toString() &&
      candidate.feeHBAR === formatEther(debitWei - TINY),
    "Activation reported debit differs",
  );
  return debitWei;
}

export async function verifyActivationReceipt(
  index: number,
  candidate: unknown,
  expectedRecipient: string,
  rpc: JsonRpcProvider,
  load: Retrieve,
) {
  check(
    Number.isInteger(index) && index >= 0 && index < 20,
    "Unexpected conservation alias index",
  );
  const c = fields(candidate),
    hash = text(c.hash, txHash, "activation EVM hash");
  const recipient = getAddress(expectedRecipient),
    target = text(c.accountId, accountId, "activation native ID");
  const stamp = text(c.timestamp, consensus, "activation timestamp");
  const txId = text(
    c.nativeTransactionId,
    /^0\.0\.[1-9]\d*-\d{10}-\d{9}$/,
    "activation native transaction ID",
  );
  text(c.creationTimestamp, consensus, "creation timestamp");
  nativeDigest(c.nativeParentHash);
  nativeDigest(c.nativeCreateHash);
  check(
    c.recipient === recipient && recipient !== ADMIN && target !== ADMIN_ID,
    "Unexpected activation beneficiary",
  );
  const [chain, tx, receipt, result, group, byStamp] = await Promise.all([
    rpc.getNetwork(),
    rpc.getTransaction(hash),
    rpc.getTransactionReceipt(hash),
    load("/contracts/results/" + hash).then(fields),
    load("/transactions/" + txId).then(fields),
    load("/transactions?timestamp=" + stamp).then(fields),
    verifyAccount(ADMIN_ID, ADMIN, load),
    verifyAccount(target, recipient, load),
  ]);
  check(
    chain.chainId === 296n &&
      tx &&
      receipt &&
      tx.hash === hash &&
      receipt.hash === hash &&
      tx.chainId === 296n &&
      tx.type === 0 &&
      tx.from === ADMIN &&
      tx.to === recipient &&
      tx.value === TINY &&
      tx.data === "0x" &&
      tx.gasPrice > 0n &&
      tx.gasLimit * tx.gasPrice <= feeLimit &&
      tx.nonce >= 411 &&
      receipt.from === ADMIN &&
      receipt.to === recipient &&
      receipt.status === 1 &&
      receipt.logs.length === 0 &&
      receipt.blockNumber > quoteBlock &&
      tx.blockNumber === receipt.blockNumber &&
      tx.blockHash === receipt.blockHash &&
      receipt.blockNumber === c.block &&
      receipt.gasUsed > 0n &&
      receipt.gasUsed <= tx.gasLimit,
    "Activation EVM receipt differs from authorized transfer",
  );
  check(
    result.hash === hash &&
      result.result === "SUCCESS" &&
      result.timestamp === stamp &&
      result.block_number === receipt.blockNumber &&
      result.nonce === tx.nonce &&
      result.amount === 1 &&
      (getAddress(String(result.from)) === getAddress(nominalAdmin) ||
        getAddress(String(result.from)) === ADMIN) &&
      getAddress(String(result.to)) === recipient &&
      result.function_parameters === "0x" &&
      result.call_result === "0x" &&
      BigInt(String(result.chain_id)) === 296n &&
      BigInt(String(result.gas_used)) === receipt.gasUsed &&
      BigInt(String(result.gas_limit)) === tx.gasLimit &&
      BigInt(String(result.gas_price)) * TINY === tx.gasPrice,
    "Activation Mirror EVM evidence differs",
  );
  check(
    (group.links === undefined || fields(group.links).next === null) &&
      fields(byStamp.links).next === null,
    "Incomplete activation group",
  );
  const nativeRows = rows(group.transactions).map(fields);
  const matching = rows(byStamp.transactions)
    .map(fields)
    .filter(
      (r) =>
        r.consensus_timestamp === stamp &&
        r.nonce === 0 &&
        r.transaction_id === txId &&
        r.transaction_hash === c.nativeParentHash,
    );
  check(
    matching.length === 1,
    "Activation consensus does not bind native group",
  );
  const debitWei = verifyNativeRows(
    nativeRows,
    c,
    target,
    tx.gasLimit * tx.gasPrice,
  );
  return {
    rows: nativeRows,
    debitWei,
    hash,
    nonce: tx.nonce,
    block: receipt.blockNumber,
  };
}
