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

// herdr rejects reports whose seq is not higher than every previous report from
// us, so it must increase with every report from this process. Date.now() is
// the natural candidate, with the monotonic-max guarding against the same
// millisecond; the documented caveat (see herdr's docs) is that a backward
// wall-clock step across sessions may reject reports until the clock passes.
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

function sessionIdForResume(sessionId: string | null): string | null {
  // herdr re-runs this argv on restore, so it must not contain apostrophes or
  // control characters. A sessionId that breaks that rule can still be reported
  // (it is an opaque field), but it must not be turned into a re-run command.
  if (sessionId == null || !/^[A-Za-z0-9._:-]+$/.test(sessionId)) return null;
  return sessionId;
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
  // on the user's PATH.
  if (sessionId != null) args.push("--agent-session-id", sessionId);
  const resumeId = sessionIdForResume(sessionId);
  if (resumeId != null) args.push("--", RESUME_COMMAND, "--resume", resumeId);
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
  try {
    const child = transport.spawn(bin, args, {
      detached: true,
      stdio: "ignore",
      surviveAfterOctoExit: true,
    });
    child.unref();
    child.once("error", () => {});
  } catch {}
}

export function reportHerdrState(
  sessionId: string | null,
  status: ProgramStatus | undefined,
): void {
  const env = herdrEnv();
  if (env == null || status == null || released) return;
  send(env.bin, paneReportArgs(env.paneId, status, sessionId, nextSeq()));
}

export function releaseHerdrAgent(): void {
  if (released) return;
  const env = herdrEnv();
  if (env == null) return;
  released = true;
  send(env.bin, paneReleaseArgs(env.paneId, nextSeq()));
}

export function __resetHerdrStateForTests(): void {
  lastSeq = 0;
  released = false;
}
