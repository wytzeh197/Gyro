import { CodeMode, Tool } from "@opencode/codemode";
import { Effect } from "effect";

// Model source runs only in the confined interpreter, never in this host.
const MAX_FRAME_BYTES = 131072;
const pending = new Map();
let nextId = 0,
  executing = false,
  finished = false,
  returnedBytes = 0;
process.stdout.on("error", (error) => {
  if (error?.code === "EPIPE") process.exit(0);
});
const send = (value) => {
  const payload = JSON.stringify(value) + "\n";
  process.stdout.write(payload);
};
function failAllPending(message) {
  for (const call of pending.values()) call.reject(new Error(message));
  pending.clear();
}
function emitResult(value) {
  if (finished) return;
  finished = true;
  send(value);
  process.stdin.pause();
}
function hostCall(name, input) {
  return Effect.tryPromise({
    try: (signal) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        const frame = JSON.stringify({ type: "call", id, name, input });
        if (Buffer.byteLength(frame) > MAX_FRAME_BYTES) {
          reject(new Error("Tool call frame exceeds size limit"));
          return;
        }
        const abort = () => {
          pending.delete(id);
          reject(new Error("Call interrupted"));
        };
        signal.addEventListener("abort", abort, { once: true });
        pending.set(id, {
          resolve: (value) => {
            signal.removeEventListener("abort", abort);
            resolve(value);
          },
          reject: (error) => {
            signal.removeEventListener("abort", abort);
            reject(error);
          },
        });
        process.stdout.write(frame + "\n");
      }),
    catch: (error) => error,
  });
}
async function execute(message) {
  if (executing) throw new Error("Only one execution is allowed per worker");
  executing = true;
  if (
    typeof message.code !== "string" ||
    Buffer.byteLength(message.code) > 16384
  )
    throw new Error("Source exceeds the 16 KiB limit");
  if (!Array.isArray(message.tools) || message.tools.length > 4)
    throw new Error("Invalid tool catalog");
  const tools = Object.create(null);
  for (const tool of message.tools) {
    if (!/^gyro_workspace_(list|search|read|read_range)$/.test(tool.name))
      throw new Error("Tool is outside the inspection allowlist");
    tools[tool.name] = Tool.make({
      description: tool.description,
      input: tool.schema,
      output: { type: "object", additionalProperties: true },
      execute: (input) => hostCall(tool.name, input),
    });
  }
  const runtime = CodeMode.make({
    tools,
    limits: { timeoutMs: 60000, maxToolCalls: 32, maxOutputBytes: 16384 },
  });
  const { toolCalls, ...outcome } = await Effect.runPromise(
    runtime.execute(message.code),
  );
  // Rust retains child receipts; do not duplicate inputs/results in this frame.
  emitResult({ type: "result", outcome, calls: toolCalls.length });
}
function handleLine(line) {
  if (finished) return;
  try {
    if (Buffer.byteLength(line) > MAX_FRAME_BYTES)
      throw new Error("Frame too large");
    const message = JSON.parse(line);
    if (message.type === "start") {
      execute(message).catch((error) =>
        emitResult({
          type: "result",
          outcome: {
            ok: false,
            error: {
              kind: "WorkerFailure",
              message: String(error.message ?? error),
            },
          },
        }),
      );
    } else if (message.type === "response") {
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      returnedBytes += Buffer.byteLength(line);
      if (returnedBytes > 524288)
        call.reject(new Error("Intermediate data limit exceeded"));
      else if (message.error) call.reject(new Error(message.error));
      else call.resolve(message.value);
    } else throw new Error("Unknown message");
  } catch (error) {
    failAllPending("Protocol error");
    emitResult({
      type: "result",
      outcome: {
        ok: false,
        error: {
          kind: "ProtocolError",
          message: String(error.message ?? error),
        },
      },
    });
  }
}
let buffered = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  if (finished) return;
  buffered = Buffer.concat([buffered, chunk]);
  for (;;) {
    const newline = buffered.indexOf(0x0a);
    if (newline === -1) {
      if (buffered.length > MAX_FRAME_BYTES) {
        buffered = Buffer.alloc(0);
        failAllPending("Frame too large");
        emitResult({
          type: "result",
          outcome: {
            ok: false,
            error: { kind: "ProtocolError", message: "Frame too large" },
          },
        });
      }
      return;
    }
    let lineBytes = buffered.subarray(0, newline);
    buffered = buffered.subarray(newline + 1);
    if (lineBytes.length > 0 && lineBytes[lineBytes.length - 1] === 0x0d) {
      lineBytes = lineBytes.subarray(0, lineBytes.length - 1);
    }
    if (lineBytes.length > MAX_FRAME_BYTES) {
      failAllPending("Frame too large");
      emitResult({
        type: "result",
        outcome: {
          ok: false,
          error: { kind: "ProtocolError", message: "Frame too large" },
        },
      });
      return;
    }
    handleLine(lineBytes.toString("utf8"));
    if (finished) return;
  }
});
process.stdin.on("end", () => {
  if (!finished && buffered.length > 0) {
    handleLine(buffered.toString("utf8"));
    buffered = Buffer.alloc(0);
  }
  failAllPending("Host disconnected");
});
