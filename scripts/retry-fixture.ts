// Prepare a new version only after consensus proves the original cannot execute.
import { join, resolve } from "node:path";
import { JsonRpcProvider } from "ethers";
import { check, retireConfirmed } from "./fixture-transactions";
const publicAddress = "0xe0b2b709b8a2f796d765b83efd4659443e0afb19";
const isolated = "0x34ef74aa32727e6f1579458fe59646f1ed9af698";
async function main() {
  const [scope, key, originalHash, settledHash] = process.argv.slice(2),
    home = process.env.HEIRLOAN_FIXTURE_HOME;
  check(
    home && scope && key && originalHash && settledHash,
    "Provide canonical home, scope, step, original hash and settled hash",
  );
  check(
    [
      "public-" + publicAddress,
      "conservation-" + publicAddress,
      "isolated-" + isolated,
    ].includes(scope),
    "Unrecognized fixture scope",
  );
  const dir = join(resolve(home), ".env-conservation", scope);
  const rpc = new JsonRpcProvider("https://testnet.hashio.io/api", undefined, {
    batchMaxCount: 1,
  });
  try {
    check((await rpc.getNetwork()).chainId === 296n, "Wrong fixture chain");
    console.log(
      JSON.stringify(
        await retireConfirmed(
          rpc,
          dir,
          key,
          originalHash,
          settledHash,
          process.argv.includes("--retire-confirmed"),
        ),
      ),
    );
  } finally {
    await rpc.destroy();
  }
}
if (import.meta.main) await main();
