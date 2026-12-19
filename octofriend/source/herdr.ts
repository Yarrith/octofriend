import { LocalTransport } from "./transports/local.ts";
import type { ProgramStatus } from "paintcannon";

// Reports Octo's pane to herdr (https://herdr.dev/tui/docs/agents/) via the
// pane.report-agent CLI, so the pane shows up as an agent with working/idle/
// blocked state, notifications, and session restore. Everything is gated on
// the HERDR_* env vars herdr sets inside its panes; outside herdr this module
// is a no-op. Reports are fire-and-forget: a failure here never affects Octo.

const SOURCE = "octofriend";
const AGENT = "octofriend";
const RESUME_COMMAND = "octo";

const transport = new LocalTransport();

let lastSeq = 0;
let released = false;

// Sequences must increase with every report from our source, including across
// sessions. Monotonic-max over time so a skewed clock can't regress the number.
function nextSeq(): number {
  const now = Date.now();
  lastSeq = Math.max(lastSeq + 1, now);
  return lastSeq;
}

export function herdrEnv(): { bin: string; paneId: string } | null {
  if (process.env["HERDR_ENV"] !== "1") return null;
  const bin = process.env["HERDR_BIN_PATH"];
  const paneId = process.env["HERDR_PANE_ID"];
  if (!bin || !paneId) return null;
  return { bin, paneId };
}

export function herdrStateFor(status: ProgramStatus | undefined): "working" | "idle" | "blocked" {
  // "done" and "idle" both mean the turn is over and the prompt is visible.
  // "error" means a human needs to act, same as "blocked".
  switch (status?.state) {
    case "idle":
    case "done":
      return "idle";
    case "working":
      return "working";
    default:
      return "blocked";
  }
}

export function paneReportArgs(
  paneId: string,
  status: ProgramStatus,
  sessionId: string | null,
  seq: number,
): string[] {
  const args = [
    "pane",
    "report-agent",
    paneId,
    "--source",
    SOURCE,
    "--agent",
    AGENT,
    "--state",
    herdrStateFor(status),
    "--seq",
    String(seq),
  ];
  if (status.message) args.push("--message", status.message);
  // Attaching a resume command makes the session come back in the same pane
  // after a herdr server restart. The first word must be a plain command name
  // on the user's PATH; arguments must not contain apostrophes or controls.
  if (sessionId) {
    args.push("--agent-session-id", sessionId, "--", RESUME_COMMAND, "--resume", sessionId);
  }
  return args;
}

export function paneReleaseArgs(paneId: string, seq: number): string[] {
  return [
    "pane",
    "release-agent",
    paneId,
    "--source",
    SOURCE,
    "--agent",
    AGENT,
    "--seq",
    String(seq),
  ];
}

function send(bin: string, args: string[]): void {
  const child = transport.spawn(bin, args, {
    detached: true,
    stdio: "ignore",
    surviveAfterOctoExit: true,
  });
  child.once("error", () => {});
  child.once("spawn", () => child.unref());
}

export function reportHerdrState(
  sessionId: string | null,
  status: ProgramStatus | undefined,
): void {
  const env = herdrEnv();
  if (env == null || status == null) return;
  send(env.bin, paneReportArgs(env.paneId, status, sessionId, nextSeq()));
}

export function releaseHerdrAgent(): void {
  if (released) return;
  const env = herdrEnv();
  if (env == null) return;
  released = true;
  send(env.bin, paneReleaseArgs(env.paneId, nextSeq()));
}
