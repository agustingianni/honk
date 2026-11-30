/**
 * STS policies (#158): a server that offers `sts` on a TLS link asks honk to use TLS
 * only, for `duration` seconds. A policy is kept in a JSON file, written at once, so
 * it survives a restart. An IP address gets no policy, since it has no TLS server name.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname } from "node:path";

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

/**
 * A store backed by `data`. `set` first takes what `reload` finds on disk now, if
 * anything, then changes the one host and calls `save`.
 */
function store(
  data: Map<string, StsPolicy>,
  reload: () => Map<string, StsPolicy> | undefined,
  save: (data: Map<string, StsPolicy>) => void,
): StsStore {
  return {
    get: (host, now) => {
      const p = data.get(key(host));
      return p && p.expiresAt > now ? p : undefined;
    },
    set: (host, p) => {
      if (net.isIP(host) !== 0) return;
      data = reload() ?? data;
      if (!p || p.duration === 0) data.delete(key(host));
      else data.set(key(host), p);
      save(data);
    },
  };
}

export function memoryStsStore(): StsStore {
  return store(new Map(), () => undefined, () => {});
}

/**
 * A store in a JSON file. Each change reads the file again and changes only its own
 * host, so two honks on one file keep each other's policies. A file honk can't write
 * keeps the policy in memory for this run: TLS still wins until honk quits.
 */
export function fileStsStore(path: string): StsStore {
  return store(
    read(path) ?? new Map(),
    () => read(path),
    (data) => {
      try {
        mkdirSync(dirname(path), { recursive: true });
        // A temp file per process: two honks never rename each other's half-written file.
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(Object.fromEntries(data), null, 2));
        renameSync(tmp, path);
      } catch {
        // Kept in memory only.
      }
    },
  );
}

/** The policies in the file, or `undefined` when there is no file or honk can't read it. */
function read(path: string): Map<string, StsPolicy> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const data = new Map<string, StsPolicy>();
    if (parsed && typeof parsed === "object") {
      for (const [host, p] of Object.entries(parsed)) if (isPolicy(p)) data.set(key(host), p);
    }
    return data;
  } catch {
    return undefined;
  }
}

function isPolicy(p: unknown): p is StsPolicy {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return typeof o.port === "number" && typeof o.duration === "number" && typeof o.expiresAt === "number";
}
