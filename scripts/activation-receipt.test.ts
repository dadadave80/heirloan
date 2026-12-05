import { expect, test } from "bun:test";
import { formatEther, toBeHex, type JsonRpcProvider } from "ethers";
import { ADMIN, ADMIN_ID } from "./fixture-admin";
import { verifyActivationReceipt } from "./activation-receipt";
import { TINY } from "./fixture-transactions";

const recipient = "0xfEAa70d204ed5351E9340069637a8Dc22454d45a";
const accountId = "0.0.11742912";
const hash = "0x" + "1".repeat(64);
const timestamp = "1796461836.029009291",
  creationTimestamp = "1796461836.029009292";
const txId = "0.0.7314364-1796461831-486145204";
const block = 43956480,
  fee = 114884406,
  gasPrice = 198n * TINY;
const parentHash = Buffer.alloc(48, 1).toString("base64");
const childHash = Buffer.alloc(48, 2).toString("base64");

function fixture() {
  const candidate = {
    hash,
    recipient,
    accountId,
    block,
    timestamp,
    creationTimestamp,
    nativeTransactionId: txId,
    nativeParentHash: parentHash,
    nativeCreateHash: childHash,
    debitWei: String((BigInt(fee) + 1n) * TINY),
    feeHBAR: formatEther(BigInt(fee) * TINY),
  };
  const tx = {
    hash,
    from: ADMIN,
    to: recipient,
    type: 0,
    chainId: 296n,
    value: TINY,
    data: "0x",
    gasPrice,
    gasLimit: 835673n,
    nonce: 411,
    blockNumber: block,
    blockHash: hash,
  };
  const mined = {
    hash,
    from: ADMIN,
    to: recipient,
    status: 1,
    logs: [],
    blockNumber: block,
    blockHash: hash,
    gasUsed: 607854n,
  };
  const rpc = {
    getNetwork: async () => ({ chainId: 296n }),
    getTransaction: async () => tx,
    getTransactionReceipt: async () => mined,
  } as unknown as JsonRpcProvider;
  const common = {
    transaction_id: txId,
    entity_id: accountId,
    scheduled: false,
    result: "SUCCESS",
    token_transfers: [],
    nft_transfers: [],
    staking_reward_transfers: [],
  };
  const parent = {
    ...common,
    name: "ETHEREUMTRANSACTION",
    nonce: 0,
    charged_tx_fee: fee,
    transaction_hash: parentHash,
    consensus_timestamp: timestamp,
    parent_consensus_timestamp: null,
    transfers: [
      { account: "0.0.802", amount: fee, is_approval: false },
      { account: ADMIN_ID, amount: -fee - 1, is_approval: false },
      { account: accountId, amount: 1, is_approval: false },
    ],
  };
  const child = {
    ...common,
    name: "CRYPTOCREATEACCOUNT",
    nonce: 1,
    charged_tx_fee: 0,
    transaction_hash: childHash,
    consensus_timestamp: creationTimestamp,
    parent_consensus_timestamp: timestamp,
    transfers: [],
  };
  const result = {
    hash,
    result: "SUCCESS",
    timestamp,
    block_number: block,
    nonce: 411,
    amount: 1,
    from: toBeHex(10499114, 20),
    to: recipient,
    function_parameters: "0x",
    call_result: "0x",
    chain_id: "0x128",
    gas_used: 607854,
    gas_limit: 835673,
    gas_price: "0xc6",
  };
  const nativeGroup = { transactions: [parent, child] };
  const sender = { account: ADMIN_ID, evm_address: ADMIN, deleted: false },
    target = { account: accountId, evm_address: recipient, deleted: false };
  const data: Record<string, unknown> = {
    ["/contracts/results/" + hash]: result,
    ["/transactions/" + txId]: nativeGroup,
    ["/transactions?timestamp=" + timestamp]: {
      transactions: [parent],
      links: { next: null },
    },
    ["/accounts/" + ADMIN]: sender,
    ["/accounts/" + ADMIN_ID]: sender,
    ["/accounts/" + accountId]: target,
    ["/accounts/" + recipient]: target,
  };
  const verify = () =>
    verifyActivationReceipt(
      0,
      candidate,
      recipient,
      rpc,
      async (path) => data[path],
    );
  return {
    candidate,
    tx,
    mined,
    parent,
    child,
    result,
    nativeGroup,
    target,
    verify,
  };
}

test("binds a separately authorized activation to its two native rows and the EVM signer", async () => {
  const { verify, parent, child } = fixture();
  expect(await verify()).toEqual({
    rows: [parent, child],
    debitWei: (BigInt(fee) + 1n) * TINY,
    hash,
    nonce: 411,
    block,
  });
});

test("refuses altered signers, side payments, unrelated creations, wrong EVM evidence or account mappings", async () => {
  type F = ReturnType<typeof fixture>;
  const edits: ((f: F) => void)[] = [
    (f) => {
      f.tx.from = recipient;
    },
    (f) => {
      f.tx.gasLimit += 1000000n;
    },
    (f) => {
      f.mined.blockHash = "other";
    },
    (f) => {
      f.parent.transfers[0]!.account = recipient;
    },
    (f) => {
      f.parent.transfers[1]!.amount--;
    },
    (f) => {
      f.child.entity_id = ADMIN_ID;
    },
    (f) => {
      f.child.parent_consensus_timestamp = creationTimestamp;
    },
    (f) => {
      f.nativeGroup.transactions.push(f.child);
    },
    (f) => {
      f.result.nonce++;
    },
    (f) => {
      f.target.evm_address = ADMIN;
    },
    (f) => {
      f.candidate.nativeCreateHash = parentHash;
    },
    (f) => {
      f.candidate.debitWei = "0";
    },
  ];
  for (const edit of edits) {
    const f = fixture();
    edit(f);
    await expect(f.verify()).rejects.toThrow();
  }
});
