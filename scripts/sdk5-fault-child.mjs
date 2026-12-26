import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
const [scenario, phase, dir] = process.argv.slice(2);
const original = globalThis.fetch;
const trace = [];
function snapshot() {
  const db = new DatabaseSync(
    join(dir, (scenario === "A" ? "alice" : "bob") + ".sqlite"),
    { readOnly: true },
  );
  try {
    const row = db.prepare("SELECT * FROM resource_tasks").get();
    const stage = readFileSync(row.staging_path);
    const hash = (data) => createHash("sha256").update(data).digest("hex");
    if (scenario === "C")
      assert.equal(
        hash(readFileSync(row.path)),
        hash(readFileSync(join(dir, "source.bin"))),
      );
    return {
      id: row.resource_id,
      state: row.state,
      confirmed: row.confirmed,
      length: stage.length,
      hash: hash(stage),
    };
  } finally {
    db.close();
  }
}
const before = phase === "recover" ? snapshot() : undefined;
globalThis.fetch = async (input, init) => {
  const path = new URL(input).pathname;
  const range = new Headers(init?.headers).get("range");
  const put = path.includes("/chunks/");
  const get = path.endsWith("/content");
  const ack = path.endsWith("/ack");
  if (
    phase === "transfer" &&
    (scenario === "A"
      ? path.endsWith("/chunks/1")
      : scenario === "B"
        ? get && trace.some((t) => t.range)
        : ack)
  ) {
    process.send({ pause: snapshot(), trace });
    await once(process, "message");
    throw Error("Unexpected release");
  }
  if (before && scenario === "A" && put) {
    const index = Number(path.split("/").pop());
    const db = new DatabaseSync(join(dir, "alice.sqlite"), { readOnly: true });
    const stage = readFileSync(
      db.prepare("SELECT staging_path FROM resource_tasks").get().staging_path,
    );
    db.close();
    assert.ok(
      stage
        .subarray(
          index * before.confirmed,
          index * before.confirmed + init.body.length,
        )
        .equals(init.body),
    );
  }
  const response = await original(input, init);
  if (put || get || ack || path.endsWith("/upload"))
    trace.push({
      path,
      range,
      status: response.status,
      ...(path.endsWith("/upload")
        ? { confirmed: (await response.clone().json()).confirmed }
        : {}),
    });
  return response;
};
await import("./sdk5-resources.mjs");
process.send({ before, trace });
