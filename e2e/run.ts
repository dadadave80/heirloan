import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { asset } from "../web/lib/borrower";
import type { Address } from "viem";

const declarations = Bun.file("web/next-env.d.ts");
const before = await declarations.text();
const anvil = spawn(
  "anvil",
  ["--host", "127.0.0.1", "--port", "0", "--chain-id", "296", "--color", "never"],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const anvilClosed = once(anvil, "close");
try {
  const output = createInterface({ input: anvil.stdout });
  const rpc = await Promise.race([
    new Promise<string>((resolve) => {
      output.on("line", (line) => {
        const port = /^Listening on 127\.0\.0\.1:(\d+)$/.exec(line.trim())?.[1];
        if (port) resolve("http://127.0.0.1:" + port);
      });
    }),
    anvilClosed.then(([code]) => {
      throw Error("Anvil exited before accepting RPC requests (" + code + ").");
    }),
  ]);
  const seed = Bun.spawnSync(["bun", "scripts/browser-fixture.ts", rpc], {
    stdin: "ignore",
    stderr: "inherit",
  });
  if (!seed.success) throw Error("Unable to deploy and fund the local borrower fixture.");
  const fixture = JSON.parse(seed.stdout.toString()) as {
    diamond: Address;
    borrower: Address;
    offerId: number;
    asset: Address;
  };
  if (fixture.asset.toLowerCase() !== asset.toLowerCase())
    throw Error("Unexpected local settlement token address.");

  const test = Bun.spawn(["bun", "x", "--no-install", "playwright", "test", ...process.argv.slice(2)], {
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      HEIRLOAN_E2E_BORROWER: fixture.borrower,
      HEIRLOAN_E2E_OFFER: String(fixture.offerId),
      NEXT_PUBLIC_HEIRLOAN_RPC: rpc,
      NEXT_PUBLIC_HEIRLOAN_DIAMOND: fixture.diamond,
    },
  });
  process.exitCode = await test.exited;
} finally {
  anvil.kill();
  await anvilClosed;
  // Next dev rewrites these import paths even when the app code is unchanged.
  const devDeclarations = before.replaceAll('"./.next/types/', '"./.next/dev/types/');
  if (devDeclarations !== before && await declarations.text() === devDeclarations)
    await Bun.write(declarations, before);
}
