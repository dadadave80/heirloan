import { getAddress, isAddress, zeroAddress } from "viem";
import { nameGatewayError, nameProxy } from "../../../../lib/name-gateway";

export async function GET(_request: Request, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  if (!isAddress(account) || getAddress(account) === zeroAddress)
    return nameGatewayError("Enter a valid nonzero Hedera EVM address.", 400);
  return nameProxy("/name-sync/" + getAddress(account));
}
