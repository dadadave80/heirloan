import { getAddress, zeroAddress, zeroHash, type Address } from "viem";
import { heirloanAbi, loanPayerAbi } from "../generated/heirloan";
import { client, product } from "./borrower";

export async function readManagedLoan(id: bigint, account?: Address, blockNumber?: bigint) {
  if ((await client.getChainId()) !== 296) throw Error("The RPC is not on Hedera testnet.");
  const block = await client.getBlock(blockNumber === undefined ? {} : { blockNumber });
  const protocol = { abi: heirloanAbi, address: product, blockNumber: block.number } as const;
  const loan = await client.readContract({ ...protocol, functionName: "loan", args: [id] });
  if (loan.status === 0 || loan.borrower === zeroAddress)
    throw Error("Loan not found.");
  if (loan.payer === zeroAddress || loan.schedule === zeroAddress)
    throw Error("The loan is missing a schedule or schedule payer.");
  const address = getAddress(loan.payer);
  const payer = { address, abi: loanPayerAbi, blockNumber: block.number } as const;
  const [owner, funder, expiry, released, admin] = await Promise.all([
    client.readContract({ ...payer, functionName: "diamond" }),
    client.readContract({ ...payer, functionName: "funder" }),
    client.readContract({ ...payer, functionName: "expiry" }),
    client.readContract({ ...payer, functionName: "released" }),
    account ? client.readContract({ ...protocol, functionName: "hasRole", args: [zeroHash, account] }) : false,
  ]);
  if (getAddress(owner) !== product || funder === zeroAddress || expiry <= loan.due)
    throw Error("The linked schedule payer could not be verified.");
  return {
    account, id, loan, payer: address, schedule: getAddress(loan.schedule), funder: getAddress(funder),
    expiry, released, admin,
    overdue: loan.status === 1 && block.timestamp >= loan.due,
    attestable: (loan.status === 2 || loan.status === 3) && !released && block.timestamp > expiry,
  };
}
