"use client";
import { useState } from "react";
import { formatUnits } from "viem";
export function AllocationReplay({
  start,
  allocations,
}: {
  start: string;
  allocations: string[];
}) {
  const [count, setCount] = useState(0);
  const assigned = allocations
    .slice(0, count)
    .reduce((sum, n) => sum + BigInt(n), 0n);
  return (
    <section className="replay-controls" aria-labelledby="replay-title">
      <h2 id="replay-title">Replay the recorded split</h2>
      <label htmlFor="replay-step">
        {count} of {allocations.length} delegations
      </label>
      <input
        id="replay-step"
        type="range"
        min="0"
        max={allocations.length}
        value={count}
        onChange={(e) => setCount(e.target.valueAsNumber)}
        aria-valuetext={count + " confirmed delegations"}
      />
      <p>
        <output htmlFor="replay-step" aria-live="polite">
          Sponsor capacity · {formatUnits(BigInt(start) - assigned, 6)} test
          USDC. Child capacity · {formatUnits(assigned, 6)} test USDC.
        </output>
      </p>
      <button
        type="button"
        onClick={() =>
          setCount(count === allocations.length ? 0 : allocations.length)
        }
      >
        {count === allocations.length
          ? "Restore initial limits"
          : "Apply all 20 recorded delegations"}
      </button>
    </section>
  );
}
