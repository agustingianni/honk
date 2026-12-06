/**
 * STS policies (#158): a server that offers `sts` on a TLS link asks honk to use TLS
 * only, for `duration` seconds. A policy is kept in a JSON file, written at once, so
 * it survives a restart. An IP address gets no policy, since it has no TLS server name.
 */

import { closeSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname } from "node:path";
import { domainToASCII } from "node:url";
import { makePrivateFolder, writeFileAtomic } from "../../writeFileAtomic.ts";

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
export function stsHost(host: string): string | undefined {
  const h = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  // Trailing dots go after domainToASCII, which turns "。" into ".".
  const k = (domainToASCII(h) || h.toLowerCase()).replace(/\.+$/, "");
  // Both forms: domainToASCII turns "127.1" and "0x7f000001" into "127.0.0.1".
  return k === "" || net.isIP(h.replace(/\.+$/, "")) !== 0 || net.isIP(k) !== 0 ? undefined : k;
}

type Policies = Map<string, StsPolicy>;

const live = (p: StsPolicy | undefined, now: number): StsPolicy | undefined => (p && p.expiresAt > now ? p : undefined);

/** `undefined` or a duration of 0: no policy. */
const kept = (p: StsPolicy | undefined): StsPolicy | undefined => (p && p.duration !== 0 ? p : undefined);

export function memoryStsStore(): StsStore {
  const data: Policies = new Map();
  return {
    get: (host, now) => {
      const k = stsHost(host);
      return k === undefined ? undefined : live(data.get(k), now);
    },
    set: (host, p) => {
      const k = stsHost(host);
      if (k === undefined) return;
      const keep = kept(p);
      if (keep) data.set(k, keep);
      else data.delete(k);
    },
  };
}

/**
 * A store in a JSON file, read again at each get and set, so a hand edit (or deleting
 * the file) works at the next /connect, and two honks keep each other's policies.
 *
 * What honk sees is the file as last read, plus its own changes the file does not have
 * yet. Those stay and win until a write succeeds, so a folder or file honk can't write
 * still keeps TLS for this run. A file honk can't read is never written over: the
 * policies in it are not honk's to erase. A file that is not JSON is copied aside to
 * sts.json.broken first, and then written over.
 */
export function fileStsStore(path: string): StsStore {
  let known: Policies = new Map();
  /** Host -> its policy, or undefined for a removal, that the file does not have yet. */
  const unsaved = new Map<string, StsPolicy | undefined>();
  /** False when the last read failed: then nothing is written. */
  let writable = true;

  const view = (): Policies => {
    const r = read(path);
    writable = r !== undefined;
    if (r !== undefined) known = r;
    const out = new Map(known);
    for (const [k, p] of unsaved) {
      if (p) out.set(k, p);
      else out.delete(k);
    }
    return out;
  };

  return {
    get: (host, now) => {
      const k = stsHost(host);
      return k === undefined ? undefined : live(view().get(k), now);
    },
    set: (host, p) => {
      const k = stsHost(host);
      if (k === undefined) return;
      unsaved.set(k, kept(p));
      // Locked from the read to the rename, or two honks would each drop the other's change.
      locked(path, () => {
        const data = view();
        if (!writable) return;
        try {
          writeFileAtomic(path, JSON.stringify(Object.fromEntries(data), null, 2));
          known = data;
          unsaved.clear();
        } catch {
          // Kept in `unsaved`: TLS still wins for this run.
        }
      });
    },
  };
}

/** A lock older than this is from a honk that died holding it. */
const STALE_LOCK_MS = 2_000;
/** The longest `locked` waits for another honk before it goes on anyway. */
const LOCK_WAIT_MS = 500;

/**
 * Runs `fn` while holding sts.json.lock. A write takes well under a millisecond, so a
 * short wait is enough; a lock honk can't make (a read-only folder) or can't get in
 * time does not stop `fn`, which then only risks the race the lock is for.
 */
function locked(path: string, fn: () => void): void {
  const lock = `${path}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  let held = false;
  try {
    // As writeFileAtomic would make it: the lock comes first, so this runs first.
    makePrivateFolder(dirname(path));
  } catch {
    // The write fails too, and says nothing: the policy stays in memory.
  }
  while (!held && Date.now() < until) {
    try {
      closeSync(openSync(lock, "wx"));
      held = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") break;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmSync(lock, { force: true });
      } catch {
        // Gone already: try again.
      }
      // Without a pause the loop takes the CPU from the honk that holds the lock, which
      // then holds it longer.
      Bun.sleepSync(1);
    }
  }
  try {
    fn();
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

/**
 * The policies in the file: none when there is no file, or when it was not JSON and is
 * now copied aside. `undefined` when honk can't read it, or can't copy a broken one.
 */
function read(path: string): Policies | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return keepBroken(path, text) ? new Map() : undefined;
  const data: Policies = new Map();
  for (const [host, p] of Object.entries(parsed)) {
    const k = stsHost(host);
    if (k !== undefined && isPolicy(p)) data.set(k, p);
  }
  return data;
}

/**
 * Copies a broken file's text to sts.json.broken, or to a new name if that holds other
 * text. Copied, not moved: another honk may have written a good file since this read.
 * False when the copy failed.
 */
function keepBroken(path: string, text: string): boolean {
  try {
    for (let n = 0; ; n++) {
      const copy = n === 0 ? `${path}.broken` : `${path}.broken-${n}`;
      let old: string;
      try {
        old = readFileSync(copy, "utf8");
      } catch {
        // Private, like sts.json: it names the servers you connect to.
        writeFileSync(copy, text, { mode: 0o600 });
        return true;
      }
      if (old === text) return true;
    }
  } catch {
    return false;
  }
}

function isPolicy(p: unknown): p is StsPolicy {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return typeof o.port === "number" && typeof o.duration === "number" && typeof o.expiresAt === "number";
}
