export type JournalRecord = {
  v: 1;
  type: "decision" | "outcome" | "book" | "identity";
  id: string;
  body: Record<string, unknown>;
  applicationId?: string;
  loanId?: string;
};

const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", {fatal:true});
const types = new Set(["decision", "outcome", "book", "identity"]);

function validate(record: JournalRecord) {
  if (record.v !== 1 || !types.has(record.type) || !/^[a-zA-Z0-9:.@_-]{1,160}$/.test(record.id) ||
      !record.body || typeof record.body !== "object" || Array.isArray(record.body)) throw Error("Invalid journal record");
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n=>n.toString(16).padStart(2,"0")).join("");
}

export async function messagesFor(record: JournalRecord) {
  validate(record);
  const json = JSON.stringify(record);
  const bytes = encode.encode(json);
  if (bytes.length <= 1024) return [json];
  if (bytes.length > 32 * 1024) throw Error("Journal record exceeds 32 KiB");
  const hash = await digest(bytes);
  const count = Math.ceil(bytes.length / 480);
  return Array.from({length: count}, (_, index) => JSON.stringify({
    v:1, type:"chunk", id:record.id, hash, index, count,
    data:btoa(String.fromCharCode(...bytes.slice(index * 480, (index + 1) * 480))),
  }));
}

export async function readRecord(messages: readonly string[]): Promise<JournalRecord> {
  if (!messages.length || messages.length > 69) throw Error("Incomplete journal entry");
  const entries = messages.map(message => {
    if (encode.encode(message).length > 1024) throw Error("Oversized HCS message");
    return JSON.parse(message);
  });
  const first = entries[0];
  if (first.type !== "chunk") {
    if (entries.length !== 1) throw Error("Ambiguous journal entry");
    validate(first);
    return first;
  }
  if (first.count !== entries.length) throw Error("Incomplete journal chunks");
  const slices: Uint8Array[] = new Array(entries.length);
  for (const part of entries) {
    if (part.v !== 1 || part.type !== "chunk" || part.id !== first.id || part.hash !== first.hash ||
        part.count !== first.count || !Number.isInteger(part.index) || part.index < 0 || part.index >= entries.length ||
        slices[part.index] || typeof part.data !== "string") throw Error("Conflicting journal chunks");
    const raw = atob(part.data);
    if (!raw.length || raw.length > 480) throw Error("Invalid chunk size");
    slices[part.index] = Uint8Array.from(raw, char=>char.charCodeAt(0));
  }
  const bytes = new Uint8Array(slices.reduce((n,s)=>n+s.length,0));
  let offset = 0;
  for (const slice of slices) { bytes.set(slice,offset); offset += slice.length; }
  if (await digest(bytes) !== first.hash) throw Error("Journal digest mismatch");
  const record = JSON.parse(decode.decode(bytes));
  validate(record);
  if (record.id !== first.id) throw Error("Journal ID mismatch");
  return record;
}
