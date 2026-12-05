import { originalSchedule, scheduledEvidence, type Retrieve } from "../../../../../../scripts/schedule-evidence";
import { positiveId, product } from "../../../../../lib/borrower";
import { readManagedLoan } from "../../../../../lib/managed-loan";

const noStore = { "cache-control": "no-store" };
const respond = (body: object, status = 200) => Response.json(body, { status, headers: noStore });

function evidenceSource(): Retrieve | undefined {
  if (process.env.NODE_ENV !== "development") return;
  const source = process.env.HEIRLOAN_SCHEDULE_MIRROR_FIXTURE_URL;
  if (!source) return;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(source))
    throw Error("Expected a loopback schedule fixture.");
  return async (path) => {
    if (!path.startsWith("/") || path.startsWith("//")) throw Error("Expected a fixture path.");
    const response = await fetch(source + path, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error("Schedule fixture unavailable.");
    return response.json();
  };
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!positiveId(id)) return respond({ error: "Enter a valid loan ID." }, 400);
  try {
    const state = await readManagedLoan(BigInt(id));
    if (!state.attestable)
      return respond({ error: "The loan must be closed and its schedule payer eligible for release." }, 409);
    const load = evidenceSource();
    const booked = await originalSchedule(product, state.payer, state.schedule, state.id, load);
    if (booked.expiry !== state.expiry) throw Error("Mismatch between schedule booking and payer expiry.");
    const receipt = await scheduledEvidence(product, state.payer, state.schedule, state.id, booked.gasLimit, load);
    if (receipt.expiry !== String(state.expiry) + ".000000000") throw Error("Unexpected native schedule expiry.");
    if (receipt.status === "pending") return respond({ status: "pending" });
    return respond({
      status: "confirmed", loanId: id, payer: state.payer, schedule: state.schedule,
      transactionId: receipt.txId, digest: receipt.hash.digest, feeTinybars: receipt.fee,
    });
  } catch {
    return respond({ error: "The native schedule receipt could not be verified. Check Mirror and try again." }, 503);
  }
}
