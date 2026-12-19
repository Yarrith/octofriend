import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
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

describe("herdrEnv", () => {
  it("is null outside herdr", () => {
    expect(herdrEnv()).toBeNull();
  });

  it("is null inside a herdr pane missing env vars", () => {
    process.env["HERDR_ENV"] = "1";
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
});
