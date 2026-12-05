import {
  decodeEventLog,
  formatUnits,
  getAddress,
  isHex,
  pad,
  toEventSelector,
  type Address,
  type Hex,
} from "viem";
import { deployment, heirloanAbi } from "../generated/heirloan";

const mirror = "https://testnet.mirrornode.hedera.com";
const events = new Set(
  [
    "Offered(uint256,address,address,bytes32,uint256,uint64,uint256,uint64)",
    "Borrowed(uint256,address,uint256,uint256,uint256,uint256,uint256)",
    "Repaid(uint256,address,uint256,uint256,uint256,uint256)",
    "Defaulted(uint256,address,uint256)",
    "LossApplied(uint256,address,address,uint256,uint256,uint256)",
    "PremiumAccrued(uint256,address,uint256)",
  ].map((signature) => toEventSelector(signature)),
);
const dayMs = 86_400_000;
type Page = {
  logs: {
    address: string;
    timestamp: string;
    topics: Hex[];
    data: Hex;
    index: number;
  }[];
  links: { next: string | null };
};
export function dayRange(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Invalid UTC day");
  const start = Date.parse(day + "T00:00:00Z");
  if (
    !Number.isFinite(start) ||
    new Date(start).toISOString().slice(0, 10) !== day
  )
    throw Error("Invalid UTC day");
  return { start: start / 1000, end: (start + dayMs) / 1000 };
}

export async function loanHistory(
  account: Address,
  day: string,
  request: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  if (!deployment || deployment.chainId !== 296)
    throw Error("Missing testnet product");
  const path =
    "/api/v1/contracts/" + deployment.diamond.toLowerCase() + "/results/logs";
  const { start, end } = dayRange(day);
  const query = new URLSearchParams({
    limit: "100",
    order: "desc",
    topic2: pad(account).toLowerCase(),
  });
  query.append("timestamp", "gte:" + start + ".000000000");
  query.append("timestamp", "lt:" + end + ".000000000");
  let next: string | null = path + "?" + query;
  const seen = new Set<string>();
  const entries: {
    title: string;
    detail: string;
    time: string;
    index: number;
    terms?: string;
  }[] = [];
  const amount = (n: bigint) => formatUnits(n, 6) + " test USDC";
  while (next) {
    const url: URL = new URL(next, mirror);
    if (url.origin !== mirror || url.pathname !== path || seen.has(url.href))
      throw Error("Invalid Mirror next page");
    seen.add(url.href);
    const r = await request(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) throw Error("Mirror could not return this account history");
    const page: Page = await r.json();
    for (const log of page.logs) {
      if (
        getAddress(log.address) !== getAddress(deployment.diamond) ||
        log.topics[2]?.toLowerCase() !== pad(account).toLowerCase() ||
        !/^\d{10}\.\d{9}$/.test(log.timestamp) ||
        Number(log.timestamp.slice(0, 10)) < start ||
        Number(log.timestamp.slice(0, 10)) >= end ||
        !isHex(log.data) ||
        !Number.isSafeInteger(log.index)
      )
        throw Error("Invalid product event");
      if (!log.topics[0] || !events.has(log.topics[0])) continue;
      const topics = log.topics as [Hex, ...Hex[]];
      const event = decodeEventLog({
        abi: heirloanAbi,
        topics,
        data: log.data,
      });
      const item = (title: string, detail: string, terms?: string) =>
        entries.push({
          title,
          detail,
          time: log.timestamp,
          index: log.index,
          ...(terms ? { terms } : {}),
        });
      switch (event.eventName) {
        case "Offered": {
          const a = event.args;
          item(
            "Offer " + a.offerId,
            amount(a.principal) +
              " principal · " +
              amount(a.interest) +
              " premium · " +
              String(a.term / 60n) +
              " minute term",
            "/borrow/offer/" + a.offerId,
          );
          break;
        }
        case "Borrowed": {
          const a = event.args;
          item(
            "Loan " + a.loanId + " drawn",
            amount(a.principal) +
              " · due " +
              new Date(Number(a.due) * 1000)
                .toISOString()
                .replace("T", " ")
                .replace(".000Z", " UTC"),
            "/borrow/loan/" + a.loanId,
          );
          break;
        }
        case "Repaid": {
          const a = event.args;
          item(
            "Loan " + a.loanId + " repaid",
            amount(a.principal + a.protocolPremium + a.delegationPremium) +
              " returned · " +
              amount(a.earnedAdded) +
              " credit earned",
            "/borrow/loan/" + a.loanId,
          );
          break;
        }
        case "Defaulted": {
          const a = event.args;
          item(
            "Loan " + a.loanId + " defaulted",
            amount(a.principal) + " principal written off",
            "/borrow/loan/" + a.loanId,
          );
          break;
        }
        case "LossApplied": {
          const a = event.args;
          item(
            "Loss on loan " + a.loanId,
            amount(a.edgeReduction) +
              " removed from the delegation · " +
              amount(a.earnedBurn) +
              " earned credit and " +
              amount(a.baseBurn) +
              " seed capital absorbed",
          );
          break;
        }
        case "PremiumAccrued": {
          const a = event.args;
          item(
            "Loan " + a.loanId + " premium accrued",
            amount(a.amount) + " claim credited to this account",
          );
          break;
        }
      }
    }
    next = page.links.next;
  }
  return entries;
}
