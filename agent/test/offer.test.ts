import { describe, expect, test } from "bun:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  zeroAddress,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { heirloanAbi as abi } from "../../web/generated/heirloan";
import { runOffer, advanceOffer } from "../src/intake/offer";
import type { Application } from "../src/intake/application";

const seed = "0x27948195325941D2Cb528c075338335EdF02c79C",
  diamond = "0x1111111111111111111111111111111111111111",
  borrower = "0x2222222222222222222222222222222222222222";
const a: Application = {
  account: borrower,
  id: toHex(88, { size: 32 }),
  expiry: 900,
  principal: 1000,
  termSeconds: 7200,
  name: "fixture.eth",
  nonce: toHex(2, { size: 32 }),
  consent: "0x",
};
const interest = 45;
type Chain = Parameters<typeof runOffer>[0];
type Cursor = Parameters<typeof runOffer>[4];
function fixture() {
  const signed: Awaited<ReturnType<Chain["sign"]>>[] = [],
    sent: Hex[] = [];
  let mined: TransactionReceipt | null = null;
  const child = { parent: seed, activeLoan: 0n, limit: 800n, debt: 100n };
  const terms = {
    borrower,
    sponsor: seed,
    applicationId: a.id,
    principal: 1000n,
    interest: 45n,
    term: 7200n,
    expiresAt: 900n,
    funder: zeroAddress,
    config: { reserve: 300000000n },
  } as const;
  const chain: Chain = {
    now: async () => 800n,
    borrower: async () => ({ ...child, parent: child.parent as typeof seed }),
    terms: async () => terms,
    async sign(action) {
      const raw = toHex(signed.length + 1),
        p = { action, raw, hash: keccak256(raw), nonce: signed.length };
      signed.push(p);
      return p;
    },
    receipt: async () => mined,
    relay: async (p) => {
      sent.push(p.raw);
    },
  };
  function mine(topics: readonly unknown[], data: Hex) {
    mined = {
      status: "success",
      transactionHash: signed.at(-1)!.hash,
      blockNumber: 20n,
      from: seed,
      to: diamond,
      logs: [{ address: diamond, topics, data }],
    } as unknown as TransactionReceipt;
  }
  const step = (state: Cursor) =>
    runOffer(chain, a, interest, diamond, JSON.parse(JSON.stringify(state)));
  return {
    signed,
    sent,
    mine,
    chain,
    child,
    step,
    terms,
    clear: () => {
      mined = null;
    },
  };
}

describe("paid offer execution", () => {
  test("persists raw bytes before sending, replays only those bytes, attests event terms and funds the exact offer", async () => {
    const f = fixture();
    let state = (await f.step({ confirmed: [] })).state as Cursor;
    expect(state.pending?.action).toEqual({ kind: "sponsor", delta: "300" });
    expect(f.sent).toEqual([]);
    await f.step(state);
    await f.step(state);
    expect(f.sent).toEqual([state.pending!.raw, state.pending!.raw]);
    expect(f.signed).toHaveLength(1);
    f.mine(
      encodeEventTopics({
        abi,
        eventName: "DelegationChanged",
        args: { parent: seed, child: borrower, applicationId: a.id },
      }),
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }],
        [800n, 1100n],
      ),
    );
    state = (await f.step(state)).state as Cursor;
    f.child.limit = 1100n;
    state = (await f.step(state)).state as Cursor;
    expect(state.pending?.action.kind).toBe("offer");
    f.mine(
      encodeEventTopics({
        abi,
        eventName: "Offered",
        args: { offerId: 19n, borrower, sponsor: seed },
      }),
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "uint256" },
          { type: "uint64" },
          { type: "uint256" },
          { type: "uint64" },
        ],
        [a.id, 1000n, 7200n, 45n, 900n],
      ),
    );
    state = (await f.step(state)).state as Cursor;
    expect(state.offerId).toBe("19");
    state = (await f.step(state)).state as Cursor;
    expect(state.pending?.action).toEqual({ kind: "fund", offerId: "19" });
    f.mine(
      encodeEventTopics({
        abi,
        eventName: "ScheduleFunded",
        args: { offerId: 19n, funder: seed },
      }),
      encodeAbiParameters([{ type: "uint256" }], [300000000n]),
    );
    const final = await f.step(state);
    expect(final.next).toBeNull();
    expect((final.state as Cursor).status).toBe("funded");
    expect((final.state as Cursor).confirmed.map((x) => x.kind)).toEqual([
      "sponsor",
      "offer",
      "fund",
    ]);
    expect(await f.step(final.state as Cursor)).toEqual(final);
  });
  test("existing capacity skips delegation and unrelated receipt cannot create an offer", async () => {
    const f = fixture();
    f.child.limit = 1500n;
    const s = (await f.step({ confirmed: [] })).state as Cursor;
    expect(s.pending?.action.kind).toBe("offer");
    f.mine([], "0x");
    expect((await f.step(s)).state).toMatchObject({
      status: "review-required",
    });
    expect(f.signed).toHaveLength(1);
  });
  test("fails closed on expired authorization, changed reserve or another parent", async () => {
    const f = fixture();
    f.chain.now = async () => 900n;
    expect((await f.step({ confirmed: [] })).state).toMatchObject({
      status: "review-required",
    });
    f.chain.now = async () => 890n;
    f.chain.terms = async () => ({ ...f.terms, config: { reserve: 1n } });
    expect((await f.step({ confirmed: [], offerId: "9" })).state).toMatchObject(
      { status: "review-required" },
    );
    f.child.parent = borrower;
    expect((await f.step({ confirmed: [] })).state).toMatchObject({
      status: "review-required",
    });
    expect(f.signed).toHaveLength(0);
  });
  test("a transient RPC fault preserves the original journal for a retry", async () => {
    const f = fixture();
    const s = (await f.step({ confirmed: [] })).state as Cursor;
    f.chain.relay = async () => {
      throw Error("RPC offline");
    };
    await expect(f.step(s)).rejects.toThrow("RPC offline");
    expect(f.signed).toHaveLength(1);
    expect(s.pending!.hash).toEqual(keccak256(s.pending!.raw));
  });
  test("unsigned or unpaid decisions cannot reach a signing service", async () => {
    await expect(
      advanceOffer(
        { kind: "offer", applicationId: a.id, state: null, version: 1 },
        { application: a, status: "decided" } as never,
        {} as never,
      ),
    ).rejects.toThrow("paid");
  });
});
