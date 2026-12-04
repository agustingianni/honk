// The flags of every honk binary build. `bun run build` runs this file to build
// a binary for this machine into dist/honk, and scripts/release.ts imports
// buildFlags to build one for each platform. CI runs `bun run build`, so it
// builds with the same flags as the binaries that ship.
import { $ } from "bun";

export const buildFlags = [
  "--compile",
  // --production minifies and sets NODE_ENV, which picks React's production
  // build. The development one is slower, and its debug data for each element
  // grows the memory without end in a busy channel. --compile alone leaves
  // NODE_ENV unset.
  "--production",
  // Do not read a .env or a bunfig.toml from the folder where honk starts. A
  // bunfig.toml there could preload code into honk.
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  // --bytecode compiles the code ahead of time, so honk starts faster. It
  // needs --format=esm, because index.tsx uses a top-level await.
  "--bytecode",
  "--format=esm",
];

/**
 * On Linux, the --define that fixes OpenTUI's libc to this machine's. OpenTUI's
 * loader imports its musl package when OPENTUI_LIBC is "musl" at run time, and
 * the glibc one otherwise. bun install puts only this machine's package in
 * node_modules (since OpenTUI 0.9.13 marks each one's libc), so the bundler
 * could not resolve the other import. With the value fixed, it drops that
 * branch. scripts/release.ts does the same for its musl targets.
 */
function libcFlags(): string[] {
  if (process.platform !== "linux") return [];
  // Only glibc fills in glibcVersionRuntime, as in Node.
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  const header = report.header;
  const libc = header.glibcVersionRuntime ? "glibc" : "musl";
  return ["--define", `process.env.OPENTUI_LIBC=${JSON.stringify(libc)}`];
}

if (import.meta.main) {
  await $`bun build src/index.tsx ${buildFlags} ${libcFlags()} --outfile dist/honk`;
}
