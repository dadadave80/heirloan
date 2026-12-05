import { hashPattern } from "../../../../../agent/src/intake/application";
import { applicationError, applicationProxy } from "../../../../lib/application-gateway";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!hashPattern.test(id)) return applicationError("Invalid application ID.", 400);
  return applicationProxy("/applications/" + id);
}
