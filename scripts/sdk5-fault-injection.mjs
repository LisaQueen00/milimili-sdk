import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
function run(scenario, phase, dir) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL("./sdk5-fault-child.mjs", import.meta.url), [
      scenario,
      phase,
      dir,
    ]);
    let evidence,
      timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 60000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("message", (message) => {
      evidence = message;
      if (message.pause) child.kill("SIGKILL");
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      console.log(
        JSON.stringify({
          scenario,
          phase,
          pid: child.pid,
          code,
          signal,
          ...evidence,
        }),
      );
      if (
        timedOut ||
        !evidence ||
        (phase === "transfer" ? signal !== "SIGKILL" : code !== 0)
      )
        reject(Error("Unexpected child exit"));
      else resolve(evidence);
    });
  });
}
for (const scenario of ["A", "B", "C"]) {
  const dir = mkdtempSync(join(tmpdir(), "sdk5-"));
  try {
    const { pause } = await run(scenario, "transfer", dir);
    const { before, trace } = await run(scenario, "recover", dir);
    assert.deepEqual(before, pause);
    const { id, state, confirmed, length } = pause;
    assert.equal(
      state,
      { A: "uploading", B: "downloading", C: "awaiting_ack" }[scenario],
    );
    assert.ok(
      confirmed > 0 &&
        (scenario === "A" ? length > 2 * confirmed : length === confirmed),
    );
    assert.ok(
      trace.every(
        (t) => t.path.includes(id) && t.status >= 200 && t.status < 300,
      ),
    );
    assert.ok(trace.some((t) => t.path.endsWith("/ack") && t.status === 204));
    const ranges = trace.filter((t) => t.range);
    if (scenario === "A") {
      assert.equal(trace[0].confirmed, confirmed);
      assert.deepEqual(
        trace
          .filter((t) => t.path.includes("/chunks/"))
          .map((t) => t.path.split("/").pop()),
        ["1", "2"],
      );
    } else if (scenario === "B")
      assert.equal(
        ranges[0].range,
        "bytes=" + confirmed + "-" + (2 * confirmed - 1),
      );
    else assert.equal(ranges.length, 0);
  } catch (error) {
    console.error(scenario, error);
    process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
