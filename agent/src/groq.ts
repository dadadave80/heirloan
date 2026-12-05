import {
  calibratedLikelihoods,
  validateSnapshot,
  type Calibration,
  type MirrorSnapshot,
  type Prior,
} from "./underwriting";

export type FreeGroq = { plan: "free"; apiKey: string };
const MODEL = "openai/gpt-oss-20b";
const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
const schema = {
  type: "object",
  additionalProperties: false,
  required: ["priorBps", "flagGivenDefaultBps", "flagGivenRepayBps"],
  properties: {
    priorBps: { type: "integer" },
    flagGivenDefaultBps: { type: "integer" },
    flagGivenRepayBps: { type: "integer" },
  },
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function bps(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10000;
}

/** Explicit invocation only. The deployment must verify the key belongs to a free-tier organization. */
export async function estimateWithGroq(
  config: FreeGroq,
  snapshot: MirrorSnapshot,
  termSeconds: number,
  calibration: Calibration,
  request: FetchLike = fetch,
): Promise<Prior> {
  if (config.plan !== "free" || !config.apiKey?.trim())
    throw Error("A verified free Groq organization and its key are required");
  validateSnapshot(snapshot, termSeconds);
  const rates = calibratedLikelihoods(calibration);
  const facts = {
    termSeconds,
    repaid: snapshot.repaid,
    defaulted: snapshot.defaulted,
    active: snapshot.active,
    ...rates,
  };
  const res = await request(ENDPOINT, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      authorization: "Bearer " + config.apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      reasoning_effort: "low",
      max_completion_tokens: 1024,
      store: false,
      messages: [
        {
          role: "system",
          content:
            "Estimate the basis-point probability of default by the end of the requested term for this in-house or outside Hedera testnet agent. The counts describe its Heirloan history; thin histories carry uncertainty. In JSON give priorBps and copy both supplied calibrated flag likelihoods unchanged. Each probability is an integer from 0 to 10000. Do not take actions.",
        },
        { role: "user", content: JSON.stringify(facts) },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "heirloan_prior", strict: true, schema },
      },
    }),
  });
  // Provider errors can contain prompts or credential detail. Return only the status to callers.
  if (!res.ok) throw Error("Groq estimate unavailable (HTTP " + res.status + ")");
  const raw: unknown = await res.json();
  if (
    !object(raw) ||
    raw.model !== MODEL ||
    typeof raw.id !== "string" ||
    !/^[\w.-]{1,128}$/.test(raw.id) ||
    !Array.isArray(raw.choices) ||
    raw.choices.length !== 1
  )
    throw Error("Malformed Groq response");
  const choice: unknown = raw.choices[0];
  if (
    !object(choice) ||
    choice.finish_reason !== "stop" ||
    !object(choice.message) ||
    typeof choice.message.content !== "string"
  )
    throw Error("Incomplete Groq estimate");
  let model: unknown;
  try {
    model = JSON.parse(choice.message.content);
  } catch {
    throw Error("Invalid Groq estimate JSON");
  }
  if (
    !object(model) ||
    Object.keys(model).length !== 3 ||
    !bps(model.priorBps) ||
    !bps(model.flagGivenDefaultBps) ||
    !bps(model.flagGivenRepayBps) ||
    model.flagGivenDefaultBps !== rates.flagGivenDefaultBps ||
    model.flagGivenRepayBps !== rates.flagGivenRepayBps
  ) {
    throw Error("Invalid Groq probabilities or mismatched calibration");
  }
  return {
    provider: "groq",
    model: MODEL,
    requestId: raw.id,
    priorBps: model.priorBps,
    ...rates,
  };
}
