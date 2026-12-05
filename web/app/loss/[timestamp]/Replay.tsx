"use client";
import { useState, type CSSProperties } from "react";
type Row = {
  address: string;
  depth: number;
  limit: string;
  effect?: { step: number; edge: string; earned: string; base: string };
};
export function Replay({ rows }: { rows: Row[] }) {
  const [run, setRun] = useState(0);
  return (
    <section className="replay-controls" aria-label="Verified sponsor loss path">
      <button type="button" onClick={() => setRun(run + 1)}>
        Replay loss along the sponsor path
      </button>
      <ul className="register loss-register" key={run}>
        {rows.map((r) => (
          <li
            key={r.address}
            style={
              {
                "--depth": r.depth,
                "--step": r.effect?.step ?? 0,
              } as CSSProperties
            }
            className={
              r.effect ? (run ? "loss-step replaying" : "loss-step") : undefined
            }
          >
            <div className="identity">
              <span>
                {r.effect
                  ? "Loss step " + (r.effect.step + 1)
                  : "Outside the loss path"}
              </span>
              <a href={"/history/" + r.address}>{r.address}</a>
            </div>
            <div>
              {r.effect && (
                <p>
                  Delegation reduced by {r.effect.edge} · Earned credit absorbed{" "}
                  {r.effect.earned} · Seed capital absorbed {r.effect.base}
                </p>
              )}
              <p>Credit limit at block close · {r.limit} test USDC</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
