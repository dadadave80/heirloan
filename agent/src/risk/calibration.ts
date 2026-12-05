import type { Calibration } from "../underwriting";

const DAY = 86_400n * 1_000_000_000n;
const stamp = /^(0|[1-9]\d{0,10})\.(\d{9})$/;
function nanos(timestamp: string) {
  const m = stamp.exec(timestamp);
  if (!m) throw Error("Invalid consensus timestamp");
  return BigInt(m[1]!) * 1_000_000_000n + BigInt(m[2]!);
}
export function ageFinding(created: string, asOf: string): "flag" | "clear" {
  const age = nanos(asOf) - nanos(created);
  if (age < 0n) throw Error("Account created after observation");
  return age < 14n * DAY ? "flag" : "clear";
}
export type Subject = {
  applicationId: string;
  name: string;
  account: string;
  accountId: string;
};
export async function readAge(subject: Subject, asOf: string, request = fetch) {
  if (!/^0\.0\.[1-9]\d{0,17}$/.test(subject.accountId))
    throw Error("Invalid Mirror account ID");
  const url =
    "https://testnet.mirrornode.hedera.com/api/v1/accounts/" +
    subject.accountId;
  const res = await request(url, {
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw Error("Mirror account history unavailable");
  const row = (await res.json()) as {
    account?: string;
    evm_address?: string;
    deleted?: boolean;
    created_timestamp?: string;
  };
  if (
    row.account !== subject.accountId ||
    row.deleted !== false ||
    row.evm_address?.toLowerCase() !== subject.account.toLowerCase() ||
    !row.created_timestamp
  )
    throw Error("Unverified Mirror account history");
  return {
    finding: ageFinding(row.created_timestamp, asOf),
    created: row.created_timestamp,
    asOf,
    url,
  };
}

// Deterministic Mulberry32 PRNG for the synthetic study, never used for payments.
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const world = { newGivenDefault: 0.75, newGivenRepay: 0.2 };
export function drawCase(rng: () => number, relation = world) {
  const priorBps = [100, 400, 800, 1600, 3500][Math.floor(rng() * 5)]!;
  const defaulted = rng() * 10_000 < priorBps;
  const young =
    rng() < (defaulted ? relation.newGivenDefault : relation.newGivenRepay);
  const ageSeconds = Math.floor(
    (young ? rng() * 14 : 14 + rng() * 350) * 86_400,
  );
  const asOf = "1800000000.000000000",
    created = String(1_800_000_000 - ageSeconds) + ".000000000";
  return { priorBps, defaulted, finding: ageFinding(created, asOf) };
}
export function calibrate(): Calibration {
  const rng = random(0xc411b);
  const result = {
    id: "age14-synthetic-v1",
    defaultCases: 0,
    flaggedDefaults: 0,
    repayCases: 0,
    flaggedRepayments: 0,
  };
  for (let i = 0; i < 20_000; i++) {
    const c = drawCase(rng);
    if (c.defaulted) {
      result.defaultCases++;
      if (c.finding === "flag") result.flaggedDefaults++;
    } else {
      result.repayCases++;
      if (c.finding === "flag") result.flaggedRepayments++;
    }
  }
  return result;
}

// Published result of calibrate(). Tests reproduce these counts with the documented seed.
export const CALIBRATION = {
  id: "age14-synthetic-v1",
  defaultCases: 2576,
  flaggedDefaults: 1907,
  repayCases: 17424,
  flaggedRepayments: 3509,
} as const satisfies Calibration;
