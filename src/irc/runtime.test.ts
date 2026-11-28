import { describe, expect, test } from "bun:test";
import { describeEventError, describeLineError } from "./runtime.ts";

describe("describeLineError", () => {
  function throwInOnNumeric(message: string): unknown {
    function onNumeric() {
      throw new Error(message);
    }
    try {
      onNumeric();
    } catch (err) {
      return err;
    }
  }

  test("says what failed and where, with the file name only", () => {
    const { text } = describeLineError(":srv 470 goose #a #b :Forwarding", throwInOnNumeric("no buffer"));
    expect(text).toStartWith("A bug in honk: it could not handle this line from the server (no buffer, at onNumeric (runtime.test.ts:");
    expect(text).toEndWith("): :srv 470 goose #a #b :Forwarding");
  });

  test("gives the same key for the same bug on the same command", () => {
    const a = describeLineError(":srv 470 goose #a #b :x", new Error("no buffer"));
    const b = describeLineError("@time=1 :srv 470 goose #c #d :y", new Error("no buffer"));
    const other = describeLineError(":srv 477 goose #a :x", new Error("no buffer"));
    expect(a.key).toBe(b.key);
    expect(other.key).not.toBe(a.key);
  });

  test("names an error without a message, and a thrown value that is not an Error", () => {
    expect(describeLineError("PING :x", new TypeError("")).text).toContain("(TypeError, at ");
    expect(describeLineError("PING :x", "just a string").text).toContain("(just a string): PING :x");
  });

  test("cuts a long line to 512 characters", () => {
    const line = `:srv NOTICE goose :${"x".repeat(2000)}`;
    const { text } = describeLineError(line, "bug");
    expect(text).toEndWith(`${line.slice(0, 512)}...`);
  });
});

describe("describeEventError", () => {
  test("names the event and what failed", () => {
    const { text, key } = describeEventError("privmsg", new Error("no buffer"));
    expect(text).toStartWith("A bug in honk: it could not handle the privmsg event (no buffer, at ");
    expect(key).not.toBe(describeEventError("notice", new Error("no buffer")).key);
    expect(describeEventError("join", "just a string").text).toBe(
      "A bug in honk: it could not handle the join event (just a string)",
    );
  });
});
