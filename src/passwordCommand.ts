/**
 * "passwordCommand" and "serverPasswordCommand" (#429): honk runs a command, such as
 * ["pass", "show", "libera"], at each connect and uses the first line it prints as the
 * password.
 */

/** Why a password command gave no password. Its message never holds what the command printed. */
export class PasswordCommandError extends Error {}

/**
 * How long a password command may take. Long enough to type a passphrase in a GUI
 * prompt, such as pinentry-mac, or to touch a fingerprint reader for 1Password.
 */
export const PASSWORD_COMMAND_TIMEOUT_MS = 60_000;

/**
 * Runs `argv` without a shell, with stdin not the terminal, and returns the first line of
 * its output. Throws a PasswordCommandError when it can't start, fails, prints nothing,
 * or takes longer than `timeoutMs`; its message starts with `key`, the config key that
 * holds the command. `signal` stops it, as when honk stops connecting.
 *
 *   await runPasswordCommand(["pass", "show", "libera"]) -> "correct horse"
 */
export async function runPasswordCommand(
  argv: readonly string[],
  {
    key = "passwordCommand",
    timeoutMs = PASSWORD_COMMAND_TIMEOUT_MS,
    signal,
  }: { key?: "passwordCommand" | "serverPasswordCommand"; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const name = `${key} ${argv[0]}`;
  let proc;
  try {
    proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (e) {
    const why = (e as { code?: string }).code === "ENOENT" ? `${argv[0]} was not found` : (e as Error).message;
    throw new PasswordCommandError(`${name} could not start: ${why}`);
  }
  const done = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  // After a kill honk stops waiting at once: a child of the command, such as a sleep
  // under sh, may keep the output open.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = new AbortController();
  const stopped = new Promise<never>((_, reject) => {
    const stop = (why: string) => {
      proc.kill();
      reject(new PasswordCommandError(`${name} ${why}`));
    };
    timer = setTimeout(() => stop(`took longer than ${timeoutMs / 1000} s`), timeoutMs);
    if (signal?.aborted) stop("was stopped");
    signal?.addEventListener("abort", () => stop("was stopped"), { once: true, signal: finished.signal });
  });
  let out: string, err: string, code: number;
  try {
    [out, err, code] = await Promise.race([done, stopped]);
  } finally {
    clearTimeout(timer);
    finished.abort();
  }
  if (code !== 0) throw new PasswordCommandError(`${name} exited with code ${code}${reason(err, out)}`);
  const password = out.split(/\r?\n/)[0]!;
  if (password === "") throw new PasswordCommandError(`${name} printed nothing`);
  return password;
}

/**
 * ": " and the last line of `stderr`, with each line of `stdout` in it hidden: a
 * command may print the password before it fails, or repeat it in its error.
 *
 *   reason("gpg: no key for hunter2\n", "hunter2\n") -> ": gpg: no key for (hidden)"
 */
function reason(stderr: string, stdout: string): string {
  let line = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
  if (line === undefined) return "";
  for (const secret of stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) line = line.replaceAll(secret, "(hidden)");
  return `: ${line}`;
}
