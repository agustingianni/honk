// Small builders for the JSON Schema of the config, shared by configSchema.ts and the
// table of settings in settings.ts. Each returns a plain object:
//
//   bool("Ring the bell.") -> { type: "boolean", description: "Ring the bell." }

export type Schema = Record<string, unknown>;

export const bool = (description: string): Schema => ({ type: "boolean", description });
export const text = (description: string): Schema => ({ type: "string", description });
export const choice = (values: readonly string[], description: string): Schema => ({ enum: [...values], description });
/** A string with something in it besides spaces. */
export const nonBlank: Schema = { type: "string", pattern: "\\S" };
export const words = (description: string, item: Schema = { type: "string" }): Schema => ({ type: "array", items: item, description });
/** A command as a list of words, run with no shell. */
export const command = (description?: string): Schema => ({
  type: "array",
  items: { type: "string" },
  prefixItems: [{ type: "string", minLength: 1 }],
  minItems: 1,
  ...(description ? { description } : {}),
});
export const proxy = (description: string): Schema => ({
  type: "string",
  // JSON Schema patterns have no flag for case, so each letter takes both.
  // Spaces around the URL are fine: the URL parser drops them.
  pattern: "^\\s*([Ss][Oo][Cc][Kk][Ss]5[Hh]?|[Hh][Tt][Tt][Pp][Ss]?)://",
  description,
});
/**
 * `s` that also takes null, for a key whose reader counts null as left out, so the
 * editor does not underline it:
 *
 *   orNull({ type: "boolean", description }) -> { anyOf: [{ type: "boolean" }, { type: "null" }], description }
 *
 * Null goes in its own anyOf branch, not in "enum" or "type": VS Code then reports the
 * value's own branch, such as 'Valid values: "all", "smart", "none".', with no null.
 */
export function orNull({ description, ...s }: Schema): Schema {
  const { anyOf, ...beside } = s;
  // A key beside an anyOf, such as "default", would be lost.
  if (anyOf && Object.keys(beside).length > 0) throw new Error(`orNull: keys beside "anyOf": ${Object.keys(beside).join(", ")}`);
  const branches = anyOf ? (anyOf as Schema[]) : [s];
  return { anyOf: [...branches, { type: "null" }], ...(description ? { description } : {}) };
}

/** `properties` with orNull on each, for an object whose every key takes null. */
export const allOrNull = (properties: Record<string, Schema>): Record<string, Schema> =>
  Object.fromEntries(Object.entries(properties).map(([key, s]) => [key, orNull(s)]));

/** An object that takes only `properties`, so a misspelled key shows as an error. */
export const object = (description: string, properties: Record<string, Schema>, required?: string[]): Schema => ({
  type: "object",
  description,
  properties,
  ...(required ? { required } : {}),
  additionalProperties: false,
});
