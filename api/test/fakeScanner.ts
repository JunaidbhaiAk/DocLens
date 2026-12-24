import net, { type AddressInfo } from "node:net";

const INSTREAM_COMMAND = Buffer.from("zINSTREAM\0", "ascii");
export const TEST_VIRUS_MARKER = "DOCLENS-TEST-VIRUS";
const VIRUS_MARKER_BYTES = Buffer.from(TEST_VIRUS_MARKER, "ascii");

export interface FakeScannerOptions {
  /** Reply with FOUND as soon as the marker is seen, before the client sends EOF. */
  earlyReply?: boolean;
  /** Called when an early reply is sent before the zero-length terminator arrives. */
  onEarlyReply?: () => void;
  /** Override the raw reply bytes sent to the client. */
  reply?: string;
  /** Accept data without ever replying, for timeout and abort tests. */
  silent?: boolean;
  /** Close the connection immediately after accepting it, with no bytes sent. */
  closeEmpty?: boolean;
  /** Receives the full reassembled payload once the zero-length frame arrives. */
  onFile?: (data: Buffer) => void;
}

export interface FakeScanner {
  host: string;
  port: number;
  close: () => Promise<void>;
}

/** Minimal TCP server speaking clamd's zINSTREAM protocol for tests. */
export async function startFakeScanner(options: FakeScannerOptions = {}): Promise<FakeScanner> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);

    if (options.closeEmpty) {
      socket.resume();
      socket.end();
      return;
    }

    let buffer: Buffer = Buffer.alloc(0);
    let started = false;
    let expectedLength: number | null = null;
    let done = false;
    const chunks: Buffer[] = [];

    const replyAndClose = (message: string) => {
      if (done) return;
      done = true;
      // Drain incoming bytes after FIN so the OS never sends RST before the client reads the reply.
      socket.resume();
      socket.end(message);
    };

    const finishStream = () => {
      if (done || options.silent) return;
      const full = Buffer.concat(chunks);
      options.onFile?.(full);
      if (options.reply !== undefined) {
        replyAndClose(options.reply);
        return;
      }
      if (full.includes(VIRUS_MARKER_BYTES)) {
        replyAndClose("stream: Doclens.Test.Virus FOUND\0");
        return;
      }
      replyAndClose("stream: OK\0");
    };

    socket.on("data", (data: Buffer) => {
      if (done) return;
      buffer = buffer.length === 0 ? data : Buffer.concat([buffer, data]);

      if (!started) {
        if (buffer.length < INSTREAM_COMMAND.length) return;
        const header = buffer.subarray(0, INSTREAM_COMMAND.length);
        if (!header.equals(INSTREAM_COMMAND)) {
          replyAndClose("UNKNOWN COMMAND\0");
          return;
        }
        buffer = buffer.subarray(INSTREAM_COMMAND.length);
        started = true;
      }

      while (!done) {
        if (expectedLength === null) {
          if (buffer.length < 4) return;
          const length = buffer.readUInt32BE(0);
          buffer = buffer.subarray(4);
          if (length === 0) {
            finishStream();
            return;
          }
          expectedLength = length;
        }

        if (buffer.length < expectedLength) return;
        const part = buffer.subarray(0, expectedLength);
        buffer = buffer.subarray(expectedLength);
        chunks.push(part);
        expectedLength = null;

        if (options.earlyReply && !options.silent && Buffer.concat(chunks).includes(VIRUS_MARKER_BYTES)) {
          options.onEarlyReply?.();
          replyAndClose(options.reply ?? "stream: Doclens.Test.Virus FOUND\0");
          return;
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  // Unref so a shared test scanner never prevents Vitest from exiting.
  server.unref();

  const { address, port } = server.address() as AddressInfo;
  return {
    host: address,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}

let sharedScanner: FakeScanner | null = null;

export async function ensureSharedFakeScanner(): Promise<FakeScanner> {
  if (!sharedScanner) {
    sharedScanner = await startFakeScanner();
  }
  return sharedScanner;
}
