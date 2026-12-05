import { createHash } from "node:crypto";
import { createPublicClient, decodeFunctionData, getAbiItem, getAddress, http, isHash, type Address } from "viem";
import { heirloanAbi } from "../web/generated/heirloan";

export function startScheduleMirrorFixture(rpc: string, diamond: Address) {
  diamond = getAddress(diamond);
  const chain = createPublicClient({ transport: http(rpc) });
  const scheduled = getAbiItem({ abi: heirloanAbi, name: "Scheduled" });
  const targetId = "0.0.170";
  const payerId = "0.0.171";
  const record = new Map<string, unknown>();

  async function register(hash: string) {
    if (!isHash(hash)) return new Response("Unknown callback", { status: 404 });
    const [tx, receipt] = await Promise.all([
      chain.getTransaction({ hash }), chain.getTransactionReceipt({ hash }),
    ]);
    const decoded = decodeFunctionData({ abi: heirloanAbi, data: tx.input });
    if (decoded.functionName !== "finalize" || !tx.to || getAddress(tx.to) !== getAddress(diamond) ||
      receipt.status !== "success") throw Error("Expected a mined finalize callback.");
    const loanId = decoded.args[0];
    const [event] = await chain.getLogs({
      event: scheduled, address: diamond, args: { loanId }, fromBlock: 0n,
    });
    const facts = event?.args;
    if (!facts?.payer || !facts.schedule || !facts.expiry || !facts.gasLimit ||
      getAddress(facts.payer) !== getAddress(tx.from) || receipt.gasUsed > facts.gasLimit)
      throw Error("Callback does not match the booked schedule.");
    const [created, executed] = await Promise.all([
      chain.getBlock({ blockNumber: event.blockNumber }),
      chain.getBlock({ blockNumber: receipt.blockNumber }),
    ]);
    if (executed.timestamp !== facts.expiry) throw Error("Callback is outside the booked time.");
    const scheduleId = "0.0." + BigInt(facts.schedule);
    const expiration = String(facts.expiry) + ".000000000";
    const stamp = String(executed.timestamp) + ".000000000";
    const transactionId = payerId + "-" + stamp.replace(".", "-");
    const nativeHash = createHash("sha384").update(Buffer.from(hash.slice(2), "hex")).digest();
    // Anvil records the EVM callback. These fields stand in for native Mirror accounting.
    const fee = Number(receipt.gasUsed);
    record.clear();
    record.set("/schedules/" + scheduleId, {
      schedule_id: scheduleId, consensus_timestamp: String(created.timestamp) + ".000000000",
      expiration_time: expiration, executed_timestamp: stamp, payer_account_id: payerId,
    });
    record.set("/contracts/" + diamond + "/results/logs", {
      links: { next: null }, logs: [{ address: event.address, topics: event.topics,
        data: event.data, timestamp: String(created.timestamp) + ".000000000" }],
    });
    record.set("/contracts/" + diamond, { evm_address: diamond, deleted: false, contract_id: targetId });
    const payer = getAddress(facts.payer);
    record.set("/contracts/" + payer, { evm_address: payer, deleted: false, contract_id: payerId });
    record.set("/transactions?timestamp=" + stamp, {
      transactions: [{
        consensus_timestamp: stamp, scheduled: true, name: "CONTRACTCALL", entity_id: targetId,
        result: "SUCCESS", transaction_id: transactionId, charged_tx_fee: fee,
        transfers: [{ account: payerId, amount: -fee }], transaction_hash: nativeHash.toString("base64"),
      }],
    });
    record.set("/contracts/" + targetId + "/results/" + stamp, {
      result: "SUCCESS", timestamp: stamp, to: diamond, gas_used: fee,
      block_number: Number(receipt.blockNumber), function_parameters: tx.input,
    });
    return Response.json({ transactionId, nativeHash: "0x" + nativeHash.toString("hex") });
  }

  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname.startsWith("/register/"))
        return register(url.pathname.slice("/register/".length));
      const key = url.pathname.endsWith("/results/logs") ? url.pathname : url.pathname + url.search;
      const response = record.get(key);
      return response === undefined ? new Response("Not found", { status: 404 }) : Response.json(response);
    },
  });

  return { url: server.url.origin, stop: () => server.stop(true) };
}
