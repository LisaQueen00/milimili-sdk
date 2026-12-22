import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { MilimiliError } from "./errors.js";

export interface DeviceIdentity {
  installationId: string;
  publicKey: string;
}

export class DeviceKey {
  private constructor(
    private readonly privateKey: KeyObject,
    readonly publicKey: string,
  ) {}

  static generate(): DeviceKey {
    const pair = generateKeyPairSync("ed25519");
    const raw = pair.publicKey.export({ format: "der", type: "spki" });
    return new DeviceKey(pair.privateKey, raw.subarray(-32).toString("hex"));
  }

  static fromPkcs8(value: string): DeviceKey {
    try {
      const privateKey = createPrivateKey({
        key: Buffer.from(value, "base64"),
        format: "der",
        type: "pkcs8",
      });
      const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" });
      return new DeviceKey(privateKey, publicKey.subarray(-32).toString("hex"));
    } catch (cause) {
      throw new MilimiliError("CREDENTIALS_INVALID", "Invalid Ed25519 private key", { cause });
    }
  }

  exportPkcs8(): string {
    return this.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  }
  sign(data: Uint8Array): string {
    return sign(null, data, this.privateKey).toString("hex");
  }
}
