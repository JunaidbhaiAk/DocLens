// A test's stand-in for the parser process that misbehaves on purpose. The request's "file" says how.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

async function attempt(action: () => unknown): Promise<string> {
  try {
    await action();
    return "allowed";
  } catch (err) {
    const { code, cause } = err as { code?: string; cause?: { code?: string } };
    return cause?.code ?? code ?? "failed";
  }
}

async function probe(outsideFile: string): Promise<unknown> {
  return {
    network: await attempt(() => fetch("http://1.1.1.1", { signal: AbortSignal.timeout(3000) })),
    spawn: await attempt(() => execSync("node -v")),
    write: await attempt(() => writeFileSync("written-by-parser.txt", "x")),
    read: await attempt(() => readFileSync(outsideFile)),
    env: Object.keys(process.env),
  };
}

process.once("message", async (request: { file: string }) => {
  const [command, argument = ""] = Buffer.from(request.file, "base64").toString().split("\n");
  if (command === "hang") for (;;);
  if (command === "heap") {
    const hoard: unknown[] = [];
    for (;;) hoard.push({ at: hoard.length, list: [1, 2, 3] });
  }
  if (command === "buffers") {
    const hoard: Buffer[] = [];
    // Slowly enough for the parent's memory check to see it.
    setInterval(() => hoard.push(Buffer.alloc(16 * 1024 * 1024, 1)), 20);
    return;
  }
  if (command === "crash") process.exit(1);
  const png = JSON.stringify(await probe(argument));
  process.send?.({ ok: true, result: { png }, peakMb: 0 }, () => process.disconnect?.());
});
