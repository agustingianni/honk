/**
 * Notices when the computer's network changes: Wi-Fi off or back on, another network,
 * a VPN coming up.
 *
 * There is no event for this that works the same on macOS and Linux without native
 * code, so this polls os.networkInterfaces() and compares a fingerprint of the
 * addresses. Only addresses that can reach other machines count: loopback
 * (127.0.0.1, ::1) and link-local (169.254.x.x, fe80::) addresses are left out. macOS
 * adds and drops link-local addresses on its own (AirDrop, VPN tunnels), and they
 * would look like changes.
 */

import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { blockList, LINK_LOCAL_RANGES } from "../net/ip.ts";

/** How often to look. Cheap: one system call, no network traffic. */
export const NETWATCH_INTERVAL_MS = 2_000;

export type InterfaceMap = NodeJS.Dict<NetworkInterfaceInfo[]>;

const LINK_LOCAL = blockList(LINK_LOCAL_RANGES);

function isLinkLocal(info: NetworkInterfaceInfo): boolean {
  // A zone ("fe80::1%en0") would make BlockList throw; the address before it decides.
  return LINK_LOCAL.check(info.address.split("%")[0]!, info.family === "IPv6" ? "ipv6" : "ipv4");
}

/**
 * The addresses that matter, as one sorted string. Empty when the computer has no
 * usable address (offline).
 */
export function networkFingerprint(interfaces: InterfaceMap): string {
  const entries: string[] = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      if (info.internal || isLinkLocal(info)) continue;
      entries.push(`${name} ${info.address}`);
    }
  }
  return entries.sort().join("\n");
}

export interface NetworkWatcherOptions {
  /** Called when the addresses change. `online` is false when no usable address is left. */
  onChange(online: boolean): void;
  getInterfaces?: () => InterfaceMap;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

/**
 * The one poll of this computer's addresses, shared by every watcher that reads the real
 * ones: a process that hosts many users has one IrcManager, and one watcher, per user.
 */
const shared = {
  watchers: new Set<NetworkWatcher>(),
  handle: undefined as ReturnType<typeof setInterval> | undefined,
};

function pollShared(): void {
  let now: string;
  try {
    now = networkFingerprint(networkInterfaces());
  } catch {
    return; // A failed read is "no change".
  }
  for (const w of shared.watchers) w.seen(now);
}

export class NetworkWatcher {
  private last = "";
  private handle: unknown = null;
  private readonly getInterfaces: () => InterfaceMap;

  constructor(private readonly options: NetworkWatcherOptions) {
    this.getInterfaces = options.getInterfaces ?? networkInterfaces;
    this.last = this.read();
  }

  /** True when it reads the real addresses on its own timer: then it shares one poll. */
  private get sharesPoll(): boolean {
    return !this.options.getInterfaces && !this.options.setInterval;
  }

  start(): void {
    if (this.sharesPoll) {
      shared.watchers.add(this);
      shared.handle ??= setInterval(pollShared, NETWATCH_INTERVAL_MS);
      return;
    }
    if (this.handle !== null) return;
    const set = this.options.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.handle = set(() => this.check(), NETWATCH_INTERVAL_MS);
  }

  stop(): void {
    if (this.sharesPoll) {
      shared.watchers.delete(this);
      if (shared.watchers.size === 0 && shared.handle) {
        clearInterval(shared.handle);
        shared.handle = undefined;
      }
      return;
    }
    if (this.handle === null) return;
    const clear =
      this.options.clearInterval ??
      ((h) => clearInterval(h as ReturnType<typeof setInterval>));
    clear(this.handle);
    this.handle = null;
  }

  /** Reads the addresses once and reports a change. The timer calls this. */
  check(): void {
    this.seen(this.read());
  }

  /** The addresses read now, as a fingerprint. Reports a change. */
  seen(now: string): void {
    if (now === this.last) return;
    this.last = now;
    this.options.onChange(now !== "");
  }

  private read(): string {
    try {
      return networkFingerprint(this.getInterfaces());
    } catch {
      // Treat a failed read as "no change".
      return this.last;
    }
  }
}
