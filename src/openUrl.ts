/** The characters RFC 3986 allows in a URL. Any other is percent-encoded. */
const NOT_URL_CHAR = /[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/g;

/**
 * The URL a link in someone's message may open, or undefined when it must not
 * be a link. The text comes from other people, so this is strict:
 *
 * - Only http and https: `open` would also run a "file:" URL or launch the app
 *   behind any other scheme.
 * - No user name or password: "https://github.com@evil.example/" opens evil.example.
 * - Encoded, plain ASCII. Non-ASCII becomes "%C3%A9", which older versions of
 *   `open` need to see a URL. Characters that WHATWG URLs keep, such as "\" and
 *   "|" in the query, are encoded too. xdg-open 1.3 hands the URL to `awk -v`,
 *   which decodes escapes such as "\040", "\t", and "\x20", and then splits it
 *   on spaces, tabs, and newlines. Each piece reaches the browser as its own
 *   argument, such as "--proxy-server=...". So the result must hold no
 *   whitespace and no backslash.
 *
 * The result always starts with "http", so it never looks like an option.
 * Callers pass it as the last argument, without "--": xdg-open 1.3 passes
 * anything after "--" on to gio or kde-open, even "--help-all".
 */
export function safeLinkUrl(text: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password) return undefined;
  return parsed.href.replace(
    NOT_URL_CHAR,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}

/**
 * A function that opens a link, or undefined where honk should not open one. Then
 * links are left to the terminal's own Cmd+click.
 *
 * `command` is the "linkCommand" config key (#515). A list of words, such as
 * ["/usr/bin/open", "-a", "Tor Browser"], runs with the URL as one more word, wherever honk
 * runs: you chose it. false opens nothing. Unset, honk uses the system's browser,
 * except:
 *
 * - over SSH, where the browser would start on the remote machine;
 * - on Linux and the BSDs without a display, where xdg-open falls back to a
 *   text browser that fetches the URL from this machine, out of sight;
 * - on a platform without a known command.
 *
 * The URL passes through safeLinkUrl again, and goes to the command as one
 * argument, so no shell reads it. A missing xdg-open is ignored, but a
 * "linkCommand" that can't start or exits with an error calls `onFail`: you set
 * it, so a typo in it should not look like a click that did nothing.
 */
export function linkOpener(
  command: string[] | false | undefined,
  {
    platform = process.platform,
    env = process.env,
    spawn = (cmd) => Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited,
    onFail = () => {},
  }: {
    platform?: NodeJS.Platform;
    env?: Record<string, string | undefined>;
    /** Runs the command and resolves to its exit code. */
    spawn?: (cmd: string[]) => Promise<number>;
    /** A "linkCommand" failed: `text` says how. */
    onFail?: (text: string) => void;
  } = {},
): ((url: string) => void) | undefined {
  const argv = command ?? systemOpener(platform, env);
  if (!argv) return undefined;
  const fail = (why: string) => {
    if (command) onFail(`could not open the link: "linkCommand" ${JSON.stringify(command)} ${why}`);
  };
  return (url) => {
    const safe = safeLinkUrl(url);
    if (!safe) return;
    try {
      spawn([...argv, safe]).then((code) => {
        if (code !== 0) fail(`exited with code ${code}`);
      });
    } catch (err) {
      // No such command, or a URL too long for the command line: nothing opens.
      fail(`did not start: ${(err as Error).message}`);
    }
  };
}

/** The command that opens a link in the system's browser, or undefined where there is none to use. */
function systemOpener(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] | undefined {
  if (env.SSH_CONNECTION || env.SSH_TTY) return undefined;
  // The full path: `bun run` puts node_modules/.bin first on PATH.
  if (platform === "darwin") return ["/usr/bin/open"];
  if (platform === "linux" || platform === "freebsd" || platform === "openbsd") {
    return env.DISPLAY || env.WAYLAND_DISPLAY ? ["xdg-open"] : undefined;
  }
  return undefined;
}
