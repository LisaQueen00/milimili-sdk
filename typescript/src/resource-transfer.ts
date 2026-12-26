import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { MilimiliError } from "./errors.js";
import type { BigIntStats } from "node:fs";
function stamp(s: BigIntStats): string {
  return [s.dev, s.ino, s.birthtimeNs].join(":");
}
import { loadCapabilities } from "./capabilities.js";
import { attachmentSchema } from "./protocol.js";
import { promises as fs } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import type { SignedHttpTransport } from "./http.js";
import {
  decryptResourceChunk,
  encryptResourceChunk,
  resourceChunkCount,
  type ResourceDescriptor,
} from "./resources.js";

export interface ResourceTask {
  plainStamp?: string;
  stageStamp?: string;
  id: string;
  owner?: string;
  expires?: number;
  attempts?: number;
  resourceId?: string;
  direction: "upload" | "download";
  state: string;
  path: string;
  stagingPath: string;
  descriptor?: ResourceDescriptor;
  confirmed: number;
}
export interface ResourceTaskStore {
  save(task: ResourceTask): void;
  update(id: string, patch: Partial<ResourceTask>): void;
  get(id: string): ResourceTask | undefined;
  list(): ResourceTask[];
  close?(): void;
}
export class MemoryResourceTaskStore implements ResourceTaskStore {
  private rows = new Map<string, ResourceTask>();
  save(t: ResourceTask) {
    this.rows.set(t.id, structuredClone(t));
  }
  update(id: string, p: Partial<ResourceTask>) {
    const t = this.rows.get(id);
    if (t) this.rows.set(id, { ...t, ...p });
  }
  get(id: string) {
    const t = this.rows.get(id);
    return t && structuredClone(t);
  }
  list() {
    return [...this.rows.values()].map((t) => structuredClone(t));
  }
}

interface Progress {
  id: string;
  confirmed: number;
  size: number;
  length: number;
  chunk_size: number;
  expires_at: string;
  state: string;
}
type Task = ResourceTask & { descriptor: ResourceDescriptor };
async function readBlock(file: fs.FileHandle, offset: number, length: number) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await file.read(buf, done, length - done, offset + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  return buf.subarray(0, done);
}
async function verify(path: string, d: ResourceDescriptor) {
  if (!(await fs.lstat(path)).isFile()) throw Error("Invalid destination");
  const hash = createHash("sha256");
  const file = await fs.open(path);
  try {
    for await (const part of file.createReadStream()) hash.update(part);
    if (hash.digest("hex") !== d.sha256) throw Error("Saved resource integrity check failed");
  } finally {
    await file.close();
  }
}
function checkProgress(p: Progress, d: ResourceDescriptor) {
  const length = d.size + 28 * resourceChunkCount(d.size, d.chunk_size);
  if (
    p.id !== d.id ||
    p.size !== d.size ||
    p.chunk_size !== d.chunk_size ||
    p.length !== length ||
    !Number.isSafeInteger(p.confirmed) ||
    p.confirmed < 0 ||
    p.confirmed > length ||
    (p.confirmed !== length && p.confirmed % (d.chunk_size + 28) !== 0) ||
    !Number.isFinite(Date.parse(p.expires_at))
  )
    throw Error("Invalid upload progress");
}
export class ResourceTransferClient {
  private running = new Map<string, Promise<unknown>>();
  private closed = false;
  constructor(
    private readonly transport: SignedHttpTransport,
    private readonly tasks: ResourceTaskStore = new MemoryResourceTaskStore(),
    private readonly device = "",
    private readonly staging?: string,
  ) {}
  private stage(path: string, id: string): string {
    return this.staging
      ? resolve(this.staging, id + ".milimili-staging")
      : path + "." + id + ".milimili-staging";
  }
  private readonly controllers = new Map<string, AbortController>();
  private signal(id: string): AbortSignal {
    const controller = this.controllers.get(id);
    if (!controller || controller.signal.aborted)
      throw new MilimiliError("CANCELLED", "Transfer cancelled");
    return controller.signal;
  }
  pending(): Pick<ResourceTask, "id" | "direction" | "state" | "confirmed">[] {
    return this.tasks
      .list()
      .filter((t) => !["complete", "cancelled", "expired"].includes(t.state))
      .map(({ id, direction, state, confirmed }) => ({ id, direction, state, confirmed }));
  }
  private async removeOwned(task: ResourceTask, plain: boolean): Promise<void> {
    const expected = plain ? task.plainStamp : task.stageStamp;
    if (!expected) return;
    const path = plain ? task.path + "." + task.id + ".milimili-staging.plain" : task.stagingPath;
    if (!plain && path !== this.stage(task.path, task.id)) return;
    try {
      const stat = await fs.lstat(path, { bigint: true });
      if (stat.isFile() && stamp(stat) === expected) await fs.unlink(path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  private async run<T>(id: string, work: () => Promise<T>): Promise<T> {
    if (this.closed || this.running.has(id)) throw Error("Closed client or active resource task");
    const controller = new AbortController();
    this.controllers.set(id, controller);
    const operation = work();
    this.running.set(id, operation);
    try {
      return await operation;
    } finally {
      this.running.delete(id);
      this.controllers.delete(id);
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.running.values());
  }
  private async context() {
    const caps = await loadCapabilities(this.transport);
    if (
      caps.socketProtocol !== 4 ||
      !caps.resourceLimits ||
      caps.resourceLimits.format_version !== 1
    )
      throw Error("Resources require Protocol 4");
    return {
      owner: JSON.stringify([this.transport.serverUrl, caps.userId, this.device]),
      limits: caps.resourceLimits,
    };
  }
  async upload(
    source: string,
    name: string,
    mime: string,
    chunkSize: number,
  ): Promise<ResourceDescriptor> {
    const id = randomUUID();
    return this.run(id, async () => {
      const { owner, limits } = await this.context();
      const path = resolve(source);
      const size = (await fs.stat(path)).size;
      const count = resourceChunkCount(size, chunkSize);
      if (chunkSize !== limits.chunk_size || size > Number(limits.max_file_size))
        throw Error("Resource limits exceeded");
      const key = randomBytes(32);
      const fields = {
        name: name.split(/[\\/]/).pop()?.slice(0, 255),
        mime,
        size,
        chunk_size: chunkSize,
        key: key.toString("hex"),
        format_version: 1,
        sha256: "0".repeat(64),
      };
      attachmentSchema.omit({ id: true }).parse(fields);
      const { data } = await this.transport.request<Progress>("POST", "/resources/uploads", {
        purpose: "attachment",
        size,
        length: size + 28 * count,
      });
      const descriptor = attachmentSchema.parse({ ...fields, id: data.id });
      checkProgress(data, descriptor);
      const stagingPath = this.stage(path, id);
      const task: ResourceTask = {
        id,
        owner,
        path,
        direction: "upload" as const,
        resourceId: data.id,
        stagingPath,
        state: "creating",
        confirmed: 0,
        expires: Date.parse(data.expires_at),
      };
      this.tasks.save(task);
      const hash = createHash("sha256");
      const input = await fs.open(path);
      try {
        const stage = await fs.open(stagingPath, "wx", 0o600);
        try {
          task.stageStamp = stamp(await stage.stat({ bigint: true }));
          this.tasks.update(id, { stageStamp: task.stageStamp });
          for (let i = 0; i < count; i++) {
            this.signal(id);
            const block = await readBlock(
              input,
              i * chunkSize,
              Math.min(chunkSize, size - i * chunkSize),
            );
            hash.update(block);
            await stage.writeFile(encryptResourceChunk(data.id, key, i, block, size, chunkSize));
          }
          await stage.sync();
        } finally {
          await stage.close();
        }
      } finally {
        await input.close();
      }
      descriptor.sha256 = hash.digest("hex");
      const ready = { ...task, descriptor, state: "uploading" };
      this.tasks.save(ready);
      await this.send(ready, data);
      return descriptor;
    });
  }
  private async send(task: Task, progress: Progress) {
    const d = task.descriptor;
    checkProgress(progress, d);
    const base = "/resources/" + d.id;
    const file = await fs.open(task.stagingPath);
    try {
      if ((await file.stat()).size !== progress.length) throw Error("Incomplete upload staging");
      let offset = progress.confirmed;
      while (offset < progress.length) {
        const index = offset / (d.chunk_size + 28);
        const block = await readBlock(
          file,
          offset,
          Math.min(d.chunk_size + 28, progress.length - offset),
        );
        decryptResourceChunk(d.id, Buffer.from(d.key, "hex"), index, block, d.size, d.chunk_size);
        const result = await this.transport.requestBytes("PUT", base + "/chunks/" + index, block, {
          signal: this.signal(task.id),
        });
        const next: Progress = JSON.parse(result.data.toString());
        checkProgress(next, d);
        offset += block.length;
        if (next.confirmed !== offset) throw Error("Unexpected upload offset");
        this.tasks.update(task.id, { confirmed: offset, expires: Date.parse(next.expires_at) });
      }
    } finally {
      await file.close();
    }
    const { data } = await this.transport.request<Progress>("POST", base + "/complete");
    checkProgress(data, d);
    if (data.confirmed !== progress.length || data.state !== "ready")
      throw Error("Incomplete upload");
    this.tasks.update(task.id, {
      state: "complete",
      confirmed: data.confirmed,
      expires: Date.parse(data.expires_at),
    });
    await this.clean(task);
  }
  async download(input: ResourceDescriptor, destination: string): Promise<void> {
    const id = randomUUID();
    return this.run(id, async () => {
      const descriptor = attachmentSchema.parse(input);
      const { owner } = await this.context();
      const path = resolve(destination);
      const task = {
        id,
        owner,
        path,
        descriptor,
        resourceId: descriptor.id,
        direction: "download" as const,
        state: "downloading",
        confirmed: 0,
        stagingPath: this.stage(path, id),
      };
      this.tasks.save(task);
      await this.receive(task);
    });
  }
  private async receive(task: Task) {
    const d = task.descriptor;
    const key = Buffer.from(d.key, "hex");
    const total = d.size + 28 * resourceChunkCount(d.size, d.chunk_size);
    const stage = await fs
      .open(task.stagingPath, task.stageStamp ? "r+" : "wx+", 0o600)
      .catch((error) => {
        if (error.code !== "ENOENT") throw error;
        delete task.stageStamp;
        return fs.open(task.stagingPath, "wx+", 0o600);
      });
    const temp = task.path + "." + task.id + ".milimili-staging.plain";
    try {
      const current = stamp(await stage.stat({ bigint: true }));
      if (task.stageStamp && current !== task.stageStamp)
        throw new MilimiliError("RESOURCE_ERROR", "Staging identity mismatch");
      task.stageStamp = current;
      this.tasks.update(task.id, { stageStamp: current });
      await this.removeOwned(task, true);
      const output = await fs.open(temp, "wx", 0o600);
      try {
        task.plainStamp = stamp(await output.stat({ bigint: true }));
        this.tasks.update(task.id, { plainStamp: task.plainStamp });
        const hash = createHash("sha256");
        let offset = 0;
        for (let i = 0; offset < total; i++) {
          this.signal(task.id);
          const length = Math.min(d.chunk_size + 28, total - offset);
          const decrypt = (block: Buffer) =>
            decryptResourceChunk(d.id, key, i, block, d.size, d.chunk_size);
          let plain: Buffer | undefined;
          if (offset + length <= task.confirmed) {
            const block = await readBlock(stage, offset, length);
            try {
              plain = decrypt(block);
            } catch {
              /* Replace invalid cached ciphertext from the authenticated endpoint. */
            }
          }
          if (!plain) {
            await stage.truncate(offset);
            const end = offset + length - 1;
            const response = await this.transport.requestBytes(
              "GET",
              "/resources/" + d.id + "/content",
              undefined,
              { range: "bytes=" + offset + "-" + end, signal: this.signal(task.id) },
            );
            if (
              response.headers.get("content-range") !==
              "bytes " + offset + "-" + end + "/" + total
            )
              throw Error("Invalid Content-Range");
            plain = decrypt(response.data);
            const written = await stage.write(response.data, 0, response.data.length, offset);
            if (written.bytesWritten !== response.data.length)
              throw new MilimiliError("RESOURCE_ERROR", "Incomplete staging write");
            await stage.sync();
            this.tasks.update(task.id, { confirmed: offset + length });
          }
          hash.update(plain);
          await output.writeFile(plain);
          offset += length;
        }
        if (hash.digest("hex") !== d.sha256) throw Error("Resource integrity check failed");
        await output.sync();
      } finally {
        await output.close();
      }
      try {
        await fs.link(temp, task.path);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        await verify(task.path, d);
      }
    } finally {
      await stage.close();
      await this.removeOwned(task, true);
    }
    this.tasks.update(task.id, { state: "awaiting_ack" });
    await this.ack(task);
  }
  private async ack(task: Task) {
    await verify(task.path, task.descriptor);
    await this.transport.request("POST", "/resources/" + task.descriptor.id + "/ack");
    this.tasks.update(task.id, { state: "complete" });
    await this.clean(task);
  }
  private async clean(task: ResourceTask) {
    if (!task.stagingPath) return;
    await this.removeOwned(task, false);
    if (task.direction === "download") await this.removeOwned(task, true);
    this.tasks.update(task.id, { stagingPath: "" });
  }
  async cleanupExpired(now = Date.now()): Promise<number> {
    return this.run("cleanup", async () => {
      const { owner } = await this.context();
      let count = 0;
      for (const task of this.tasks.list()) {
        if (task.owner !== owner || !task.stagingPath || this.running.has(task.id)) continue;
        if (
          !["complete", "expired", "cancelled"].includes(task.state) &&
          !(task.expires && task.expires <= now)
        )
          continue;
        await this.run(task.id, async () => {
          if (task.state !== "complete" && task.state !== "cancelled")
            this.tasks.update(task.id, { state: "expired" });
          await this.clean(task);
        });
        count++;
      }
      return count;
    });
  }
  async cancel({ id }: Pick<ResourceTask, "id">): Promise<void> {
    const active = this.running.get(id);
    if (active && this.tasks.get(id)) {
      this.controllers.get(id)?.abort();
      await Promise.allSettled([active]);
    }
    return this.run(id, async () => {
      const { owner } = await this.context();
      const task = this.tasks.get(id);
      if (!task || task.owner !== owner || task.state === "complete")
        throw Error("Invalid resource task");
      if (task.direction === "upload")
        await this.transport.request("DELETE", "/resources/" + task.resourceId + "/upload");
      this.tasks.update(id, { state: "cancelled" });
      await this.clean(task);
    });
  }
  async recoverPending(maxAttempts = 3): Promise<{ completed: number; failed: number }> {
    return this.run("recover", async () => {
      const { owner } = await this.context();
      let completed = 0,
        failed = 0;
      for (const task of this.tasks.list()) {
        if (task.owner === owner && !this.running.has(task.id) && task.direction === "download")
          await this.removeOwned(task, true);
        if (
          task.owner !== owner ||
          this.running.has(task.id) ||
          !["uploading", "downloading", "awaiting_ack"].includes(task.state) ||
          (task.attempts ?? 0) >= maxAttempts
        )
          continue;
        try {
          await this.resume(task);
          completed++;
        } catch {
          this.tasks.update(task.id, { attempts: (task.attempts ?? 0) + 1 });
          failed++;
        }
      }
      return { completed, failed };
    });
  }
  async resume({ id }: ResourceTask): Promise<void> {
    return this.run(id, async () => {
      const { owner } = await this.context();
      const row = this.tasks.get(id);
      if (!row || row.owner !== owner || !row.descriptor || row.resourceId !== row.descriptor.id)
        throw Error("Invalid task identity");
      const task = { ...row, descriptor: attachmentSchema.parse(row.descriptor) };
      if (task.state === "awaiting_ack") return this.ack(task);
      if (task.state === "downloading") return this.receive(task);
      if (task.state !== "uploading") throw Error("Task cannot resume");
      const progress = await this.transport.request<Progress>(
        "GET",
        "/resources/" + task.resourceId + "/upload",
      );
      await this.send(task, progress.data);
    });
  }
}
