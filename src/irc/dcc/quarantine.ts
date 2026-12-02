/**
 * Marks a file received over DCC as downloaded, on macOS, the way a browser marks its
 * downloads: the extended attribute com.apple.quarantine. Then, when you open an app
 * from that file, Gatekeeper checks it and asks first, and Archive Utility passes the
 * mark on to the files it unzips:
 *
 *   eve sends tool.zip, with an unsigned app inside
 *   unmarked: you unzip it and open tool.app, and it runs with no question
 *   marked:   macOS says it can't check tool.app for malicious software
 *
 * The value is flags;time in hex;app;. 0081 is what Firefox writes when it saves a file:
 *
 *   quarantineValue(1733130000000) -> "0081;674d7710;honk;"
 *
 * Linux and other systems have no such mark, so honk does nothing there.
 */

/** Runs a command with its arguments, no shell, and gives its exit code. */
export type Run = (cmd: string[]) => Promise<number>;

const run: Run = (cmd) => Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited;

/** The com.apple.quarantine value for a file honk saved at `ms` (epoch milliseconds). */
export function quarantineValue(ms: number): string {
  return `0081;${Math.floor(ms / 1000).toString(16)};honk;`;
}

/**
 * Sets com.apple.quarantine on the file at `path`, on macOS only. The path is an
 * argument, never shell text, so a file name can't run a command. Resolves with why it
 * failed, or undefined when it worked or there is nothing to do.
 */
export async function quarantine(
  path: string,
  options: { platform?: NodeJS.Platform; now?: number; run?: Run } = {},
): Promise<string | undefined> {
  if ((options.platform ?? process.platform) !== "darwin") return undefined;
  const value = quarantineValue(options.now ?? Date.now());
  try {
    const code = await (options.run ?? run)(["/usr/bin/xattr", "-w", "com.apple.quarantine", value, path]);
    return code === 0 ? undefined : `xattr exited with ${code}`;
  } catch (err) {
    return (err as Error).message;
  }
}
