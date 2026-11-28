/**
 * STS policies (#158): a server that offers `sts` on a TLS link asks honk to use TLS
 * only, for `duration` seconds. A policy is kept in a JSON file, written at once, so
 * it survives a restart. An IP address gets no policy, since it has no TLS server name.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";

export interface StsPolicy {
  readonly port: number;
  readonly duration: number;
  readonly expiresAt: number;
}

export interface StsStore {
  get(host: string, now: number): StsPolicy | undefined;
  /** `undefined`, or a duration of 0, deletes the policy. */
  set(host: string, policy: StsPolicy | undefined): void;
}

const key = (host: string): string => host.toLowerCase();

/** A store backed by `data`, which `save` writes after each change. */
function store(data: Map<string, StsPolicy>, save: () => void): StsStore {
  return {
    get: (host, now) => {
      const p = data.get(key(host));
      return p && p.expiresAt > now ? p : undefined;
    },
    set: (host, p) => {
      if (net.isIP(host) !== 0) return;
      if (!p || p.duration === 0) data.delete(key(host));
      else data.set(key(host), p);
      save();
    },
  };
}

export function memoryStsStore(): StsStore {
  return store(new Map(), () => {});
}

export function fileStsStore(path: string): StsStore {
  const data = new Map<string, StsPolicy>();
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object") {
      for (const [host, p] of Object.entries(parsed)) if (isPolicy(p)) data.set(host, p);
    }
  } catch {
    // No file yet, or a broken one: start empty.
  }
  return store(data, () => {
    writeFileSync(path + ".tmp", JSON.stringify(Object.fromEntries(data), null, 2));
    renameSync(path + ".tmp", path);
  });
}

function isPolicy(p: unknown): p is StsPolicy {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return typeof o.port === "number" && typeof o.duration === "number" && typeof o.expiresAt === "number";
}
