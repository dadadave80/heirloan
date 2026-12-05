"use client";
import { useId, useState } from "react";
import {
  DEMO_POLICY,
  decideUnderwriting,
  type UnderwritingInput,
} from "../../../agent/src/underwriting";

const units = (v: number) => (v / 1_000_000).toFixed(6);
// DIVA weights six-decimal cash units by two basis-point probabilities.
const expected = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 6,
  maximumFractionDigits: 14,
  useGrouping: false,
});
const labels = {
  "buy-check": "Buy the check",
  lend: "Lend",
  decline: "Decline",
  "await-settlement": "Await settlement",
  "await-observation": "Await observation",
};

function Scenario({ input }: { input: UnderwritingInput }) {
  const id = useId();
  const [price, setPrice] = useState(input.quote.price);
  const [principal, setPrincipal] = useState(input.principal);
  const scenario = decideUnderwriting({
    ...input,
    principal,
    quote: { ...input.quote, price },
  });
  const { grossNumerator, netNumerator, denominator } = scenario.check;
  return (
    <details>
      <summary>Explore a counterfactual</summary>
      <p>
        Change the loan size or check price using the evidence available before
        this decision. Amounts are in test USDC.
      </p>
      <div>
        <label htmlFor={id + "-principal"}>
          Loan principal · {units(principal)}
        </label>
        <input
          id={id + "-principal"}
          type="range"
          min={1}
          max={DEMO_POLICY.maxPrincipal}
          step={1}
          aria-valuetext={units(principal) + " test USDC"}
          value={principal}
          onChange={(e) => setPrincipal(e.target.valueAsNumber)}
        />
      </div>
      <div>
        <label htmlFor={id + "-price"}>Check price · {units(price)}</label>
        <input
          id={id + "-price"}
          type="range"
          min={0}
          max={Math.max(DEMO_POLICY.maxCheckSpend + 1, input.quote.price)}
          step={1}
          aria-valuetext={units(price) + " test USDC"}
          value={price}
          onChange={(e) => setPrice(e.target.valueAsNumber)}
        />
      </div>
      <output htmlFor={id + "-principal " + id + "-price"} aria-live="polite">
        <strong>{labels[scenario.action]}</strong>
        {" · Gross check value " +
          expected.format(grossNumerator / denominator / 1_000_000) +
          " · Value after price " +
          expected.format(netNumerator / denominator / 1_000_000)}
      </output>
      <p>{scenario.reason}</p>
      <button
        type="button"
        onClick={() => {
          setPrice(input.quote.price);
          setPrincipal(input.principal);
        }}
      >
        Restore recorded inputs
      </button>
    </details>
  );
}

export function DecisionCounterfactual({
  body,
}: {
  body: Record<string, unknown>;
}) {
  if (body.policyVersion !== DEMO_POLICY.version)
    return <p>Counterfactual unavailable for this policy version.</p>;
  const input = body as unknown as UnderwritingInput;
  try {
    decideUnderwriting(input);
  } catch {
    return (
      <p>The published inputs could not be verified for this calculation.</p>
    );
  }
  return <Scenario key={input.applicationId} input={input} />;
}
