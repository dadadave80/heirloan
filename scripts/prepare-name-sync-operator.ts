// Read-only. Outputs proposed zero-value owner calls after simulating each on Sepolia.
import { getAddress } from "viem";
import { registry } from "../agent/src/name-sync/registry";
const operator = getAddress(process.argv[2] ?? "");
console.log(
  JSON.stringify(
    await (
      await registry(process.env.SEPOLIA_RPC_URL)
    ).bootstrap(operator, process.argv.includes("--include-applicant")),
    null,
    2,
  ),
);
