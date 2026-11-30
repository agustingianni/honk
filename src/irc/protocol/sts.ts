/**
 * STS policies (#158): a server that offers `sts` on a TLS link asks honk to use TLS
 * only, for `duration` seconds. A policy is kept in a JSON file, written at once, so
 * it survives a restart. An IP address gets no policy, since it has no TLS server name.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname } from "node:path";
import { domainToASCII } from "node:url";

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

/**
 * The name a policy is kept under, or undefined for an IP address. "IRC.Libera.Chat."
 * and "irc.libera.chat" are one host, and so are "irc.bücher.de" and its punycode
 * "irc.xn--bcher-kva.de": Firefox (CVE-2015-0832) and curl (CVE-2022-30115) once
 * skipped HSTS for "host." because they did not do this.
 */
function key(host: string): string | undefined {
  let h = host.endsWith(".") ? host.slice(0, -1) : host;
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (net.isIP(h) !== 0) return undefined;
  return domainToASCII(h) || h.toLowerCase();
}

type Policies = Map<string, StsPolicy>;

/**
 * A store of the policies that `load` gives: `get` uses the last ones loaded, and `set`
 * loads them again, changes the one host and calls `save`.
 */
function store(load: () => Policies, save: (data: Policies) => void): StsStore {
  let data = load();
  return {
    get: (host, now) => {
      const k = key(host);
      const p = k === undefined ? undefined : data.get(k);
      return p && p.expiresAt > now ? p : undefined;
    },
    set: (host, p) => {
      const k = key(host);
      if (k === undefined) return;
      data = load();
      if (!p || p.duration === 0) data.delete(k);
      else data.set(k, p);
      save(data);
    },
  };
}

export function memoryStsStore(): StsStore {
  const data: Policies = new Map();
  return store(() => data, () => {});
}

/**
 * A store in a JSON file. Each change reads the file again and changes only its own
 * host, so two honks on one file keep each other's policies. A file honk can't write
 * keeps the policy in memory for this run: TLS still wins until honk quits.
 */
export function fileStsStore(path: string): StsStore {
  let last: Policies = new Map();
  return store(
    () => (last = read(path) ?? last),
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

/**
 * The policies in the file, or `undefined` when there is none or honk can't read it.
 * A file that is not JSON moves to `sts.json.broken`, so the next write can't erase
 * the policies a person could still save from it.
 */
function read(path: string): Policies | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    try {
      renameSync(path, path + ".broken");
    } catch {
      // Then the next write replaces it.
    }
    return undefined;
  }
  const data: Policies = new Map();
  for (const [host, p] of Object.entries(parsed)) {
    const k = key(host);
    if (k !== undefined && isPolicy(p)) data.set(k, p);
  }
  return data;
}

function isPolicy(p: unknown): p is StsPolicy {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return typeof o.port === "number" && typeof o.duration === "number" && typeof o.expiresAt === "number";
}
