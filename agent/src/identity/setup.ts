// Operator tool: emits unsigned data and simulates eth_call. No wallet or signing transport.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  createPublicClient,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  isHex,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { sepolia } from "viem/chains";
import { normalize, packetToBytes } from "viem/ens";
import { identitySnapshot, readAgentIdentity } from "./live";
import {
  accountListKey,
  consentData,
  hederaCoinType,
  hederaUsdcPreference,
  preferenceContainsUsdc,
  proofKey,
  proofTypes,
  safeWebUrl,
  verifyProof,
} from "./records";

const parent = "heirloan.eth";
const pinnedCli = "9aa8a8cc3d5804b0c094babce135fed3089646c2";
const setters = parseAbi([
  "function setData(bytes name,string key,bytes value)",
  "function setAddress(bytes name,uint256 coinType,bytes value)",
  "function setText(bytes name,string key,string value)",
  "function multicall(bytes[] calls) returns(bytes[])",
]);

export function fixtureName(input: string) {
  const name = normalize(input),
    seed = "seed." + parent;
  if (name !== seed && name !== "applicant." + seed)
    throw Error("Only the two named project fixtures can be updated");
  return name;
}
function nonzero(input: string) {
  const address = getAddress(input);
  if (address === zeroAddress) throw Error("Expected nonzero address");
  return address;
}
export type Setup = {
  name: string;
  owner: Address;
  account: Address;
  paymentAddress: Address;
  context: string;
  webEndpoint: string;
  expiresAt: bigint;
  signature: Hex;
};

export function setupCalls(input: Setup) {
  const dns = toHex(packetToBytes(fixtureName(input.name)));
  if (
    !input.context?.trim() ||
    !isHex(input.signature) ||
    input.signature === "0x"
  )
    throw Error("Missing context or signed consent");
  const setData = (key: string, value: Hex) =>
    encodeFunctionData({
      abi: setters,
      functionName: "setData",
      args: [dns, key, value],
    });
  const texts = [
    ["agent-context", input.context],
    ["agent-endpoint[web]", safeWebUrl(input.webEndpoint)],
  ] as const;
  return {
    standard: [
      ...texts.map(([key, val]) =>
        encodeFunctionData({
          abi: setters,
          functionName: "setText",
          args: [dns, key, val],
        }),
      ),
      encodeFunctionData({
        abi: setters,
        functionName: "setAddress",
        args: [dns, hederaCoinType, nonzero(input.paymentAddress)],
      }),
    ],
    data: [
      setData(
        accountListKey,
        encodeAbiParameters([{ type: "address" }], [nonzero(input.account)]),
      ),
      setData(
        proofKey(input.account),
        encodeAbiParameters(proofTypes, [input.expiresAt, input.signature]),
      ),
      setData("payment-preference", hederaUsdcPreference),
    ],
  };
}

async function prepare(input: Setup) {
  const name = fixtureName(input.name);
  const options = {
    sepoliaRpc: process.env.SEPOLIA_RPC_URL,
    hederaRpc: process.env.HEDERA_RPC_URL,
  };
  const rpc =
    options.sepoliaRpc ?? "https://ethereum-sepolia-rpc.publicnode.com";
  const { reader, universalResolver } = await identitySnapshot(name, options);
  const list = encodeAbiParameters([{ type: "address" }], [input.account]);
  const existing = await reader.data(accountListKey);
  if (existing !== "0x" && existing.toLowerCase() !== list.toLowerCase())
    throw Error("Refusing to overwrite another operating account");
  const existingPayment = await reader.paymentAddress();
  if (
    existingPayment &&
    getAddress(existingPayment) !== getAddress(input.paymentAddress)
  )
    throw Error("Refusing to overwrite a different payment recipient");
  const previousPreference = await reader.data("payment-preference");
  if (
    previousPreference !== "0x" &&
    !preferenceContainsUsdc(previousPreference)
  )
    throw Error("Refusing to replace an existing asset preference list");
  await verifyProof(
    name,
    input.account,
    encodeAbiParameters(proofTypes, [input.expiresAt, input.signature]),
    reader,
  );
  const dir = process.env.ENS_CLI_DIR;
  if (
    !dir ||
    execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim() !== pinnedCli ||
    execFileSync(
      "git",
      ["-C", dir, "status", "--porcelain", "--untracked-files=no"],
      { encoding: "utf8" },
    ).trim()
  )
    throw Error("Clean pinned official ENS CLI checkout required");
  const cli = (args: string[]) =>
    JSON.parse(
      execFileSync(
        "bun",
        [
          join(dir, "src/index.ts"),
          ...args,
          "--chain",
          "sepolia",
          "--universal-resolver",
          universalResolver,
          "--json",
        ],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            ETH_RPC_URL: rpc,
          },
        },
      ),
    );
  const state = cli(["whois", name]);
  if (
    state.kind !== "v2" ||
    state.status !== "REGISTERED" ||
    getAddress(state.owner) !== nonzero(input.owner)
  )
    throw Error("Expected project owner on registered ENSv2 name");
  const resolver = nonzero(state.resolver),
    calls = setupCalls(input);
  const operations = [
    { type: "text", key: "agent-context", value: input.context },
    {
      type: "text",
      key: "agent-endpoint[web]",
      value: safeWebUrl(input.webEndpoint),
    },
    { type: "address", chainId: 296, address: input.paymentAddress },
  ];
  const batch = cli([
    "set",
    "batch",
    name,
    "--data",
    JSON.stringify(operations),
  ]);
  if (getAddress(batch.to) !== resolver || BigInt(batch.value) !== 0n)
    throw Error("Unexpected resolver write target");
  const decoded = decodeFunctionData({ abi: setters, data: batch.data });
  if (
    decoded.functionName !== "multicall" ||
    decoded.args[0].length !== calls.standard.length ||
    decoded.args[0].some(
      (v, i) => v.toLowerCase() !== calls.standard[i]?.toLowerCase(),
    )
  )
    throw Error(
      "Official resolver calldata differs from expected record update",
    );
  // Preserve additional explicitly declared assets when the expected HTS token is already listed.
  const binaryCalls =
    previousPreference === "0x" ? calls.data : calls.data.slice(0, 2);
  const data = encodeFunctionData({
    abi: setters,
    functionName: "multicall",
    args: [[...calls.standard, ...binaryCalls]],
  });
  const client = createPublicClient({
    chain: sepolia,
    transport: http(rpc),
    ccipRead: false,
  });
  await client.call({ account: input.owner, to: resolver, data });
  return {
    chainId: sepolia.id,
    from: input.owner,
    to: resolver,
    value: "0",
    name,
    data,
  };
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "message" && args.length === 3) {
    const typed = consentData(
      fixtureName(args[0]!),
      nonzero(args[1]!),
      BigInt(args[2]!),
    );
    return {
      ...typed,
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
        ],
        ...typed.types,
      },
    };
  }
  if (mode === "verify" && args.length === 1)
    return readAgentIdentity(args[0]!, {
      sepoliaRpc: process.env.SEPOLIA_RPC_URL,
      hederaRpc: process.env.HEDERA_RPC_URL,
    });
  if (mode === "prepare" && args.length === 1) {
    const raw = await Bun.file(args[0]!).json();
    return prepare({
      ...raw,
      name: fixtureName(raw.name),
      owner: nonzero(raw.owner),
      account: nonzero(raw.account),
      paymentAddress: nonzero(raw.paymentAddress),
      expiresAt: BigInt(raw.expiresAt),
    });
  }
  throw Error(
    "Expected message <fixture-name> <operating-account> <expiry>, prepare <public-input.json>, or verify <name>",
  );
}
if (import.meta.main) {
  try {
    console.log(
      JSON.stringify(
        await main(),
        (_, v) => (typeof v === "bigint" ? v.toString() : v),
        2,
      ),
    );
  } catch (e) {
    console.error(
      e instanceof Error ? e.message.split("\n")[0] : "Identity check failed",
    );
    process.exitCode = 1;
  }
}
