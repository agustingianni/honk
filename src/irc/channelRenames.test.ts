import { expect, test } from "bun:test";
import { renamedName, withoutRename, withRename } from "./channelRenames.ts";

const fold = (name: string) => name.toLowerCase();

test("a rename maps the old name to the new one, in any case", () => {
  const renames = withRename({}, "#honk", "#goose", fold);
  expect(renames).toEqual({ "#honk": "#goose" });
  expect(renamedName(renames, "#HONK", fold)).toBe("#goose");
  expect(renamedName(renames, "#rust", fold)).toBe("#rust");
});

test("a second rename updates the first, so a lookup takes one step", () => {
  const renames = withRename(withRename({}, "#honk", "#goose", fold), "#goose", "#duck", fold);
  expect(renames).toEqual({ "#honk": "#duck", "#goose": "#duck" });
});

test("a rename back to an old name makes that name live again", () => {
  const renames = withRename(withRename({}, "#a", "#b", fold), "#b", "#a", fold);
  expect(renames).toEqual({ "#b": "#a" });
  expect(renamedName(renames, "#a", fold)).toBe("#a");
});

test("a rename that only changes case adds no entry, but updates one that pointed there", () => {
  expect(withRename({}, "#honk", "#Honk", fold)).toEqual({});
  expect(withRename({ "#old": "#honk" }, "#honk", "#Honk", fold)).toEqual({ "#old": "#Honk" });
});

test("joining the old name yourself forgets its rename", () => {
  expect(withoutRename({ "#honk": "#goose", "#a": "#b" }, "#HONK", fold)).toEqual({ "#a": "#b" });
});
