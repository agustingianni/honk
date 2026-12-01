import { expect, test } from "bun:test";
import { imageLinks, imageName, newestImageLink } from "./links.ts";

test("image links are those whose path ends like an image file", () => {
  expect(
    imageLinks("look https://i.example.com/cat.png and https://example.com/ and https://x.example/a.JPEG?w=1, ok"),
  ).toEqual(["https://i.example.com/cat.png", "https://x.example/a.JPEG?w=1"]);
  expect(imageLinks("https://example.com/cat.png.html https://example.com/?f=cat.png")).toEqual([]);
  // The same link twice gets one line, and a message gets at most three.
  expect(imageLinks("https://a.example/1.gif https://a.example/1.gif")).toEqual(["https://a.example/1.gif"]);
  expect(imageLinks([1, 2, 3, 4, 5].map((n) => `https://a.example/${n}.webp`).join(" "))).toHaveLength(3);
  // Only links the chat shows as links: no user name, only http and https.
  expect(imageLinks("https://user@evil.example/cat.png ftp://example.com/cat.png")).toEqual([]);
});

test("the name of an image link is decoded, and control characters never come through", () => {
  expect(imageName("https://i.example.com/a/cat%20photo.jpg?w=200")).toBe("cat photo.jpg");
  // The issue's case: an ESC and BEL in the file name would set the window title.
  const name = imageName("https://i.example.com/cat%1B]0;evil%07.png");
  expect(name).toBe("cat]0;evil.png");
  expect(name).not.toContain("\x1b");
  // A right-to-left override would turn "gpj.exe" around.
  expect(imageName("https://i.example.com/photo%E2%80%AEgpj.exe.png")).toBe("photogpj.exe.png");
  expect(imageName("https://i.example.com/bad%E0.png")).toBe("bad%E0.png");
  expect(imageName(`https://i.example.com/${"a".repeat(80)}.png`)).toHaveLength(40);
});

test("the newest image link is the last one of the newest chat line that has one", () => {
  const messages = [
    { kind: "message", text: "https://a.example/old.png" },
    { kind: "message", text: "https://a.example/1.png https://a.example/2.png" },
    { kind: "system", text: "https://a.example/server.png" },
    { kind: "message", text: "no links here" },
  ];
  expect(newestImageLink(messages)).toBe("https://a.example/2.png");
  expect(newestImageLink([])).toBeUndefined();
});
