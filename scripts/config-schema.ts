// Writes honk.schema.json, the JSON Schema of the config file, from src/configSchema.ts.
// Run it after a change to the config keys, the actions or the bundled themes:
//
//   bun run schema

import { join } from "node:path";
import { configSchemaText } from "../src/configSchema.ts";

const path = join(import.meta.dir, "..", "honk.schema.json");
await Bun.write(path, configSchemaText());
console.log(`wrote ${path}`);
