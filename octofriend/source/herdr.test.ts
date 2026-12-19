import { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  __resetHerdrStateForTests,
  herdrEnv,
  herdrStateFor,
  paneReportArgs,
  paneReleaseArgs,
  releaseHerdrAgent,
  reportHerdrState,
} from "./herdr.ts";

const ORIGINAL_ENV = {
  HERDR_ENV: process.env["HERDR_ENV"],
  HERDR_BIN_PATH: process.env["HERDR_BIN_PATH"],
  HERDR_PANE_ID: process.env["HERDR_PANE_ID"],
};

beforeEach(() => {
  __resetHerdrStateForTests();
  delete process.env["HERDR_ENV"];
  delete process.env["HERDR_BIN_PATH"];
  delete process.env["HERDR_PANE_ID"];
});

afterEach(() => {
  if (ORIGINAL_ENV.HERDR_ENV === undefined) delete process.env["HERDR_ENV"];
  else process.env["HERDR_ENV"] = ORIGINAL_ENV.HERDR_ENV;
  if (ORIGINAL_ENV.HERDR_BIN_PATH === undefined) delete process.env["HERDR_BIN_PATH"];
  else process.env["HERDR_BIN_PATH"] = ORIGINAL_ENV.HERDR_BIN_PATH;
  if (ORIGINAL_ENV.HERDR_PANE_ID === undefined) delete process.env["HERDR_PANE_ID"];
  else process.env["HERDR_PANE_ID"] = ORIGINAL_ENV.HERDR_PANE_ID;
});

function herdrPane(bin = "/bin/echo") {
  process.env["HERDR_ENV"] = "1";
  process.env["HERDR_BIN_PATH"] = bin;
  process.env["HERDR_PANE_ID"] = "w1:p1";
}

function makeStub(delaySec = 0): { bin: string; log: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "herdr-stub-"));
  const log = path.join(dir, "log");
  const bin = path.join(dir, "stub");
  const script =
    delaySec > 0
      ? `#!/bin/sh\nsleep ${delaySec}\necho "$@" >> '${log}'\n`
      : `#!/bin/sh\necho "$@" >> '${log}'\n`;
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  return {
    bin,
    log,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function readLines(log: string): string[] {
  try {
    return readFileSync(log, "utf8")
      .split("\n")
      .filter(line => line.length > 0);
  } catch {
    return [];
  }
}

async function waitForLines(log: string, count: number, timeoutMs = 3000): Promise<string[]> {
  const start = Date.now();
  for (;;) {
    const lines = readLines(log);
    if (lines.length >= count) return lines;
    if (Date.now() - start > timeoutMs)
      throw new Error(`timed out waiting for ${count} report lines`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function seqOf(line: string): number {
  const index = line.indexOf("--seq");
  return Number(
    line
      .slice(index + "--seq".length)
      .trim()
      .split(/\s/)[0],
  );
}

describe("herdrEnv", () => {
  it("is null outside herdr", () => {
    expect(herdrEnv()).toBeNull();
  });

  it("is null inside a herdr pane missing env vars", () => {
    process.env["HERDR_ENV"] = "1";
    expect(herdrEnv()).toBeNull();
  });

  it("is null when HERDR_ENV is not 1", () => {
    herdrPane();
    process.env["HERDR_ENV"] = "0";
    expect(herdrEnv()).toBeNull();
  });

  it("returns bin and paneId inside herdr", () => {
    herdrPane();
    expect(herdrEnv()).toEqual({ bin: "/bin/echo", paneId: "w1:p1" });
  });
});

describe("herdrStateFor", () => {
  it("maps the status table onto working/idle/blocked", () => {
    expect(herdrStateFor({ state: "working" })).toBe("working");
    expect(herdrStateFor({ state: "idle" })).toBe("idle");
    expect(herdrStateFor({ state: "done" })).toBe("idle");
    expect(herdrStateFor({ state: "blocked" })).toBe("blocked");
    expect(herdrStateFor({ state: "error" })).toBe("blocked");
    expect(herdrStateFor(undefined)).toBe("blocked");
  });
});

describe("paneReportArgs", () => {
  it("builds a report-agent command line", () => {
    expect(
      paneReportArgs("w1:p1", { state: "working", message: "Running tools" }, null, 7),
    ).toEqual([
      "pane",
      "report-agent",
      "w1:p1",
      "--source",
      "octofriend",
      "--agent",
      "octofriend",
      "--state",
      "working",
      "--seq",
      "7",
      "--message",
      "Running tools",
    ]);
  });

  it("omits the message when absent", () => {
    const args = paneReportArgs("w1:p1", { state: "idle" }, null, 7);
    expect(args).not.toContain("--message");
  });

  it("attaches a resume command and session id when a session exists", () => {
    const args = paneReportArgs("w1:p1", { state: "idle" }, "session-abc", 7);
    const index = args.indexOf("--agent-session-id");
    expect(args[index + 1]).toBe("session-abc");
    expect(args.slice(index + 2)).toEqual(["--", "octo", "--resume", "session-abc"]);
  });

  it("keeps the session id but omits the resume argv for unusable ids", () => {
    const args = paneReportArgs("w1:p1", { state: "idle" }, "bad id'\nwith newlines", 7);
    const index = args.indexOf("--agent-session-id");
    expect(args[index + 1]).toBe("bad id'\nwith newlines");
    expect(args).not.toContain("--");
  });

  it("omits the resume command without a session id", () => {
    expect(paneReportArgs("w1:p1", { state: "idle" }, null, 7)).not.toContain("--");
  });
});

describe("paneReleaseArgs", () => {
  it("builds a release-agent command line", () => {
    expect(paneReleaseArgs("w1:p1", 9)).toEqual([
      "pane",
      "release-agent",
      "w1:p1",
      "--source",
      "octofriend",
      "--agent",
      "octofriend",
      "--seq",
      "9",
    ]);
  });
});

describe("report functions", () => {
  it("no-op happily when not inside herdr", () => {
    expect(() => reportHerdrState(null, { state: "idle" })).not.toThrow();
    expect(() => releaseHerdrAgent()).not.toThrow();
  });

  it("does not throw with an unavailable herdr binary", () => {
    herdrPane("/nonexistent/herdr");
    expect(() => reportHerdrState("session-abc", { state: "idle" })).not.toThrow();
    expect(() => releaseHerdrAgent()).not.toThrow();
  });

  it("spawns the configured binary with the report argv", async () => {
    const stub = makeStub();
    try {
      herdrPane(stub.bin);
      reportHerdrState("session-123", { state: "working", message: "Running tools" });
      const [line] = await waitForLines(stub.log, 1);
      expect(line).toContain("pane report-agent w1:p1");
      expect(line).toContain("--source octofriend");
      expect(line).toContain("--agent octofriend");
      expect(line).toContain("--state working");
      expect(line).toContain("--message Running tools");
      expect(line).toContain("--agent-session-id session-123");
      expect(line).toContain("-- octo --resume session-123");
    } finally {
      stub.cleanup();
    }
  });

  it("assigns increasing seqs across reports and releases", async () => {
    const stub = makeStub();
    try {
      herdrPane(stub.bin);
      reportHerdrState(null, { state: "idle" });
      reportHerdrState(null, { state: "blocked", message: "Authentication required" });
      await waitForLines(stub.log, 2);
      releaseHerdrAgent();
      const lines = await waitForLines(stub.log, 3);
      const reports = lines.filter(line => line.includes("report-agent"));
      const releaseLine = lines.find(line => line.includes("release-agent"));
      expect(releaseLine).toBeDefined();
      const [first, second] = reports.sort((a, b) => seqOf(a) - seqOf(b));
      expect(seqOf(first)).not.toBe(seqOf(second));
      expect(seqOf(second)).toBeGreaterThan(seqOf(first));
      expect(seqOf(releaseLine!)).toBeGreaterThan(seqOf(second));
    } finally {
      stub.cleanup();
    }
  });

  it("releases once and suppresses reports afterwards", async () => {
    const stub = makeStub();
    try {
      herdrPane(stub.bin);
      releaseHerdrAgent();
      releaseHerdrAgent();
      reportHerdrState("session-123", { state: "idle" });
      await waitForLines(stub.log, 1);
      await new Promise(resolve => setTimeout(resolve, 50));
      const lines = readLines(stub.log);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("pane release-agent w1:p1");
    } finally {
      stub.cleanup();
    }
  });

  it("release survives the process exit", async () => {
    const stub = makeStub(0.5);
    const fixture = path.join(path.dirname(stub.log), "child.ts");
    const sourceDir = import.meta.dirname;
    const herdrSource = path.join(sourceDir, "herdr.ts");
    const processManagerSource = path.join(sourceDir, "process-manager.ts");
    writeFileSync(
      fixture,
      `import { processes } from "${processManagerSource}";\nimport { releaseHerdrAgent } from "${herdrSource}";\nprocesses.manager().installGlobalProcessSignalHandlers();\nreleaseHerdrAgent();\nawait processes.manager().terminateOnOctoExit();\n`,
    );
    try {
      const child = Bun.spawn([process.execPath, fixture], {
        env: {
          ...process.env,
          HERDR_ENV: "1",
          HERDR_BIN_PATH: stub.bin,
          HERDR_PANE_ID: "w1:p1",
        },
        stdio: ["ignore", "ignore", "ignore"],
      });
      const exited = await Promise.race([
        child.exited.then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 15000)),
      ]);
      if (!exited) child.kill();
      expect(exited).toBe(true);
      const [line] = await waitForLines(stub.log, 1, 15000);
      expect(line).toContain("pane release-agent w1:p1");
    } finally {
      stub.cleanup();
    }
  });
});
