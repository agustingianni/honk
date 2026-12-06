import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { oneAtATime, runPasswordCommand } from "./passwordCommand.ts";
import { tempDir } from "./testTempDir.ts";

test("the password is the first line the command prints", async () => {
  expect(await runPasswordCommand(["printf", "correct horse\nurl: example.org\n"])).toBe("correct horse");
});

test("a command that fails gives its error, without what it printed", async () => {
  const run = runPasswordCommand(["sh", "-c", "echo hunter2; echo 'gpg: decryption failed: hunter2 No secret key' >&2; exit 2"]);
  const err = await run.then(() => undefined, (e: Error) => e);
  expect(err?.message).toBe("passwordCommand sh exited with code 2: gpg: decryption failed: (hidden) No secret key");
});

/** The message of the error `run` fails with. */
const failure = (run: Promise<string>) => run.then(() => "no error", (e: Error) => e.message);

test("a command that prints nothing gives no password", async () => {
  expect(await failure(runPasswordCommand(["sh", "-c", "echo; echo second"]))).toBe("passwordCommand sh printed nothing");
});

test("a program that is not installed gives an error that names it", async () => {
  expect(await failure(runPasswordCommand(["honk-no-such-program", "show"]))).toBe(
    "passwordCommand honk-no-such-program could not start: honk-no-such-program was not found",
  );
});

test("a command that takes longer than the time limit gives no password", async () => {
  const started = Date.now();
  // The sleep keeps the output open after sh is killed: honk must not wait for it.
  const run = runPasswordCommand(["sh", "-c", "printf hunter2; sleep 5"], { timeoutMs: 100 });
  expect(await failure(run)).toBe("passwordCommand sh took longer than 0.1 s");
  // Far under the 5 s of the sleep, with room for a slow machine.
  expect(Date.now() - started).toBeLessThan(4000);
});

test("oneAtATime runs one command after the other: a YubiKey asks for one touch at a time", async () => {
  const log = join(tempDir("password-command"), "log");
  const next = oneAtATime();
  const command = (name: string) => ["sh", "-c", `echo ${name} start >> '${log}'; sleep 0.2; echo ${name} end >> '${log}'; echo pw-${name}`];
  // The second one fails: the third still runs.
  const runs = [next(() => runPasswordCommand(command("a"))), next(() => runPasswordCommand(["sh", "-c", "exit 1"])), next(() => runPasswordCommand(command("b")))];
  expect(await Promise.allSettled(runs)).toMatchObject([{ value: "pw-a" }, { status: "rejected" }, { value: "pw-b" }]);
  expect(readFileSync(log, "utf-8")).toBe("a start\na end\nb start\nb end\n");
});

test("a command stopped while it waits its turn never starts", async () => {
  const next = oneAtATime();
  const ac = new AbortController();
  const first = next(() => runPasswordCommand(["sleep", "0.2"], { timeoutMs: 1000 }).catch(() => "done"));
  const second = next(() => runPasswordCommand(["honk-no-such-program"], { signal: ac.signal }));
  ac.abort();
  await first;
  expect(await failure(second)).toBe("passwordCommand honk-no-such-program was stopped");
});
