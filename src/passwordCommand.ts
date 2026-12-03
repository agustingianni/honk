/**
 * "passwordCommand" and "serverPasswordCommand" (#429): honk runs a command, such as
 * ["pass", "show", "libera"], at each connect and uses the first line it prints as the
 * password.
 */

/**
 * How long a password command may take. Long enough to type a passphrase in a GUI
 * prompt, such as pinentry-mac, or to touch a fingerprint reader for 1Password.
 */
export const PASSWORD_COMMAND_TIMEOUT_MS = 60_000;

/**
 * Runs `argv` without a shell, with stdin not the terminal, and returns the first line of
 * its output. Throws an Error when it can't start, fails, prints nothing, or takes longer
 * than `timeoutMs`. The message starts with `key`, the config key that holds the command,
 * and never holds what the command printed. `signal` stops the command, as when honk
 * stops connecting.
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
  if (signal?.aborted) throw new Error(`${name} was stopped`);
  let proc;
  try {
    proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (e) {
    const why = (e as { code?: string }).code === "ENOENT" ? `${argv[0]} was not found` : (e as Error).message;
    throw new Error(`${name} could not start: ${why}`);
  }
  const done = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  // After a kill honk stops waiting at once: a child of the command, such as a sleep
  // under sh, may keep the output open.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = new AbortController();
  const stopped = new Promise<never>((_, reject) => {
    const stop = (why: string) => {
      proc.kill();
      reject(new Error(`${name} ${why}`));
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
  if (code !== 0) throw new Error(`${name} exited with code ${code}${reason(err, out)}`);
  const password = out.split(/\r?\n/)[0]!;
  if (password === "") throw new Error(`${name} printed nothing`);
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

/**
 * A queue that runs jobs one after the other, in the order given, also when one fails.
 * honk runs all password commands through one, so at start a password manager behind a
 * YubiKey asks for one touch at a time, and each command gets its whole time limit.
 *
 *   const next = oneAtATime();
 *   next(() => runPasswordCommand(["pass", "show", "libera"]));
 *   next(() => runPasswordCommand(["pass", "show", "oftc"])); // starts when the first ends
 */
export function oneAtATime(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (job) => {
    const run = last.then(job, job);
    last = run.catch(() => {});
    return run;
  };
}
