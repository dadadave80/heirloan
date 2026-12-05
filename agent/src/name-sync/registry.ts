import {
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  stringToHex,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { labelhash, namehash, normalize, packetToBytes } from "viem/ens";
import { sepolia } from "viem/chains";
import { catalogUrl, catalogResolver } from "../identity/live";
import { seedName } from "../identity/service";

export const projectOwner = getAddress(
  "0xDAdaDA4E8038641212262Fd94E816d4A57CDC751",
);
const abi = parseAbi([
  "function getSubregistry(string label) view returns(address)",
  "function setSubregistry(uint256 anyId,address registry)",
  "function getState(uint256 id) view returns((uint8 status,uint64 expiry,address latestOwner,uint256 tokenId,uint256 resource))",
  "function ROOT_REGISTRY() view returns(address)",
  "function findResolver(bytes name) view returns(address resolver,bytes32 node,uint256 offset)",
  "function predictProxyAddress(address deployer,uint256 salt) view returns(address)",
  "function initialize((address account,uint256 roleBitmap)[] grants)",
  "function initialize((address account,uint256 roleBitmap)[] grants,bytes[] calls)",
  "function grantRootRoles(uint256 roleBitmap,address account) returns(bool)",
  "function ROOT_RESOURCE() view returns(uint256)",
  "function roles(uint256 resource,address account) view returns(uint256)",
  "function deployProxy(address implementation,uint256 salt,bytes data) returns(address)",
  "function register(string label,address owner,address registry,address resolver,uint256 roleBitmap,uint64 expires) returns(uint256)",
]);
export const recordRoles = 1n | (1n << 4n) | (1n << 24n);
const allRoles = BigInt("0x" + "1".repeat(64));
const registrar = 1n,
  setSubregistry = 1n << 20n,
  setResolver = 1n << 24n;
const ownerRoles = (1n << 12n) | (1n << 16n) | setSubregistry | setResolver;
const administrativeOwnerRoles =
  ownerRoles | ((ownerRoles | (1n << 28n)) << 128n);
const deploymentName = (file: string, html: string) => {
  const rows = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)]
    .map((x) => x[0])
    .filter((x) =>
      x.includes("/contracts/deployments/sepolia/" + file + '.json"'),
    );
  const address =
    rows.length === 1
      ? rows[0]!.match(/>(0x[0-9a-fA-F]{40})<\/td>/)?.[1]
      : null;
  if (!address) throw Error("Missing official Sepolia " + file);
  return getAddress(address);
};
export async function registry(rpc?: string) {
  const response = await fetch(catalogUrl, {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error("ENS catalog unavailable");
  const html = await response.text(),
    universal = catalogResolver(html),
    eth = deploymentName("ETHRegistry", html),
    factory = deploymentName("VerifiableFactory", html);
  // Pinned official ENSv2 CLI Sepolia UserRegistry implementation (same release as S5).
  const implementation = getAddress(
    "0x9BD8a88719068D09ecee662f36C0E3856708366a",
  );
  const client = createPublicClient({
    chain: sepolia,
    ccipRead: false,
    transport: http(rpc ?? "https://ethereum-sepolia-rpc.publicnode.com"),
  });
  if ((await client.getChainId()) !== 11155111)
    throw Error("Wrong name registry network");
  const root = await client.readContract({
    address: universal,
    abi,
    functionName: "ROOT_REGISTRY",
  });
  if (
    (await client.readContract({
      address: root,
      abi,
      functionName: "getSubregistry",
      args: ["eth"],
    })) !== eth
  )
    throw Error("ENSv2 registry lineage differs from catalog");
  async function walk(name: string) {
    if (
      normalize(name) !== name ||
      !(name === seedName || name.endsWith("." + seedName))
    )
      throw Error("Outside seed namespace");
    const labels = name.split(".").reverse().slice(1);
    let address = eth;
    for (const label of labels.slice(0, -1)) {
      address = await client.readContract({
        address,
        abi,
        functionName: "getSubregistry",
        args: [label],
      });
      if (address === zeroAddress)
        throw Error("Parent needs a linked ENSv2 subregistry");
    }
    const label = labels.at(-1)!;
    const state = await client.readContract({
      address,
      abi,
      functionName: "getState",
      args: [BigInt(labelhash(label))],
    });
    return { address, label, state };
  }
  async function resolver(name: string) {
    const [resolved, node, offset] = await client.readContract({
      address: universal,
      abi,
      functionName: "findResolver",
      args: [toHex(packetToBytes(name))],
    });
    if (node !== namehash(name) || offset !== 0n || resolved === zeroAddress)
      throw Error("Name requires an exact attached resolver");
    return resolved;
  }
  async function roleBitmap(address: Address, operator: Address) {
    const resource = await client.readContract({
      address,
      abi,
      functionName: "ROOT_RESOURCE",
    });
    return client.readContract({
      address,
      abi,
      functionName: "roles",
      args: [resource, operator],
    });
  }
  async function proxyAddress(deployer: Address, salt: bigint) {
    return client.readContract({
      address: factory,
      abi,
      functionName: "predictProxyAddress",
      args: [deployer, salt],
    });
  }
  async function scopedRegistry(
    name: string,
    operator: Address,
    deployer: Address,
  ) {
    const salt = BigInt(
      keccak256(
        encodeAbiParameters(
          [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
          [keccak256(stringToHex("UserRegistry")), namehash(name), 0n],
        ),
      ),
    );
    const registry = await proxyAddress(deployer, salt);
    if (!(await client.getCode({ address: registry }))) {
      const grants = [
        { account: operator, roleBitmap: registrar },
        { account: projectOwner, roleBitmap: allRoles },
      ];
      const initialize = encodeFunctionData({
        abi,
        functionName: "initialize",
        args: [grants],
      });
      return {
        registry,
        operation: {
          to: factory,
          data: encodeFunctionData({
            abi,
            functionName: "deployProxy",
            args: [implementation, salt, initialize],
          }),
          purpose: "deploy-child-registry",
        },
      };
    }
    if ((await roleBitmap(registry, operator)) !== registrar)
      throw Error("Unexpected child registry role scope");
    return { registry, operation: null };
  }
  async function bootstrap(operator: Address, includeApplicant = false) {
    if (operator === projectOwner || operator === zeroAddress)
      throw Error("Expected separate operator");
    const salt = BigInt(
      keccak256(
        encodeAbiParameters(
          [{ type: "string" }, { type: "address" }],
          ["Heirloan testnet child resolver v1", operator],
        ),
      ),
    );
    const ownedResolver = await proxyAddress(projectOwner, salt);
    const seed = await walk(seedName);
    if (seed.state.status !== 2 || seed.state.latestOwner !== projectOwner)
      throw Error("Seed ownership changed");
    const parent = await client.readContract({
      address: seed.address,
      abi,
      functionName: "getSubregistry",
      args: [seed.label],
    });
    if (parent === zeroAddress) throw Error("Seed subregistry missing");
    const ops: { to: Address; data: Hex; purpose: string }[] = [];
    if (!(await client.getCode({ address: ownedResolver }))) {
      const initialize = encodeFunctionData({
        abi,
        functionName: "initialize",
        args: [
          [
            { account: projectOwner, roleBitmap: allRoles },
            { account: operator, roleBitmap: recordRoles },
          ],
          [],
        ],
      });
      ops.push({
        to: factory,
        data: encodeFunctionData({
          abi,
          functionName: "deployProxy",
          args: [
            deploymentName("PermissionedResolverImpl", html),
            salt,
            initialize,
          ],
        }),
        purpose: "deploy-scoped-child-resolver",
      });
    } else if ((await roleBitmap(ownedResolver, operator)) !== recordRoles)
      throw Error("Unexpected child resolver role scope");
    const held = await roleBitmap(parent, operator);
    if (held === 0n)
      ops.push({
        to: parent,
        data: encodeFunctionData({
          abi,
          functionName: "grantRootRoles",
          args: [registrar, operator],
        }),
        purpose: "grant-registration-in-seed-subregistry",
      });
    else if (held !== registrar)
      throw Error("Unexpected seed subregistry role scope");
    if (includeApplicant) {
      const name = "applicant." + seedName;
      const applicant = await walk(name);
      if (
        applicant.state.status !== 2 ||
        applicant.state.latestOwner !== projectOwner
      )
        throw Error("Applicant ownership changed");
      const linked = await client.readContract({
        address: applicant.address,
        abi,
        functionName: "getSubregistry",
        args: [applicant.label],
      });
      if (linked === zeroAddress) {
        const planned = await scopedRegistry(name, operator, projectOwner);
        if (planned.operation)
          ops.push({
            ...planned.operation,
            purpose: "deploy-applicant-subregistry",
          });
        ops.push({
          to: applicant.address,
          data: encodeFunctionData({
            abi,
            functionName: "setSubregistry",
            args: [applicant.state.tokenId, planned.registry],
          }),
          purpose: "attach-applicant-subregistry",
        });
      } else {
        const roles = await roleBitmap(linked, operator);
        if (roles === 0n)
          ops.push({
            to: linked,
            data: encodeFunctionData({
              abi,
              functionName: "grantRootRoles",
              args: [registrar, operator],
            }),
            purpose: "grant-registration-in-applicant-subregistry",
          });
        else if (roles !== registrar)
          throw Error("Unexpected applicant subregistry scope");
      }
    }
    for (const op of ops)
      await client.call({
        account: projectOwner,
        to: op.to,
        data: op.data,
        value: 0n,
      });
    return {
      chainId: 11155111,
      from: projectOwner,
      operator,
      ownedResolver,
      seedRegistry: parent,
      operations: ops,
    };
  }
  async function create(
    name: string,
    parent: string,
    operator: Address,
    ownedResolver: Address,
  ) {
    const entry = await walk(name),
      p = await walk(parent);
    if (
      entry.state.status !== 0 ||
      p.state.status !== 2 ||
      p.state.latestOwner !== projectOwner
    )
      throw Error("Registration is unavailable or parent ownership changed");
    if (
      (await roleBitmap(entry.address, operator)) !== registrar ||
      (await roleBitmap(ownedResolver, operator)) !== recordRoles
    )
      throw Error("Scoped registration or resolver permission missing");
    const { registry, operation } = await scopedRegistry(
      name,
      operator,
      operator,
    );
    if (operation) return operation;
    return {
      to: entry.address,
      data: encodeFunctionData({
        abi,
        functionName: "register",
        args: [
          entry.label,
          projectOwner,
          registry,
          ownedResolver,
          administrativeOwnerRoles,
          p.state.expiry,
        ],
      }),
      purpose: "register-child",
    };
  }
  return { client, universal, walk, resolver, create, bootstrap, roleBitmap };
}
