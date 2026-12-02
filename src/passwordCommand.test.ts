import { expect, test } from "bun:test";
import { runPasswordCommand } from "./passwordCommand.ts";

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
  expect(Date.now() - started).toBeLessThan(2000);
});
