import { test, expect } from "bun:test";
import { Interface, ZeroAddress, getAddress } from "ethers";
import { heirloanAbi, deployment } from "../web/generated/heirloan";
import { isolatedDiamond } from "../agent/src/books";
import { confirmDefaultLogs, depthPath } from "./fixture-default-books";
const iface = new Interface(heirloanAbi);
function evidence(isolated: boolean, burnEarned: boolean) {
  const path = isolated ? depthPath.slice(0, 1) : depthPath;
  const target = getAddress(isolated ? isolatedDiamond : deployment!.diamond),
    p = isolated ? 50000n : 1n;
  function event(name: string, args: unknown[]) {
    return {
      address: target,
      ...iface.encodeEventLog(iface.getEvent(name)!, args),
    };
  }
  const logs = [
    event("Defaulted", [3, path.at(-1), p]),
    ...path.map((who, i) =>
      event("LossApplied", [
        3,
        who,
        path[i + 1] ?? ZeroAddress,
        i === path.length - 1 ? 0 : p,
        i === 0 && burnEarned ? p : 0,
        i === 0 && !burnEarned ? p : 0,
      ]),
    ),
  ];
  if (!burnEarned) logs.push(event("SeedCapitalLoss", [path[0], p]));
  return { target, logs };
}
test("public depth-eight expenses identify exactly which root credit absorbed the receivable", () => {
  for (const earned of [false, true]) {
    const { logs, target } = evidence(false, earned);
    expect(confirmDefaultLogs(logs, target, false, 3n)).toEqual({
      baseBurn: earned ? 0n : 1n,
      earnedBurn: earned ? 1n : 0n,
    });
    expect(() =>
      confirmDefaultLogs(logs.slice(1), target, false, 3n),
    ).toThrow();
    expect(() =>
      confirmDefaultLogs([...logs, logs[1]!], target, false, 3n),
    ).toThrow();
    expect(() => confirmDefaultLogs(logs, target, false, 4n)).toThrow();
  }
});
test("isolated breaker requires the entire seed share burn on its own Diamond", () => {
  const { target, logs } = evidence(true, false);
  expect(confirmDefaultLogs(logs, target, true, 3n)).toEqual({
    baseBurn: 50000n,
    earnedBurn: 0n,
  });
  expect(() =>
    confirmDefaultLogs(logs.slice(0, -1), target, true, 3n),
  ).toThrow();
  expect(() =>
    confirmDefaultLogs(evidence(true, true).logs, target, true, 3n),
  ).toThrow();
  expect(() => confirmDefaultLogs(logs, depthPath[0]!, true, 3n)).toThrow();
});
