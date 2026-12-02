import { homedir } from "node:os";
import type { DccSettings } from "../../types.ts";

/** The "dcc" settings when the config has none, or leaves a key out (docs/adr/0007). */
export const DEFAULT_DCC: DccSettings = {
  enabled: false,
  downloads: `${homedir()}/Downloads/honk`,
  maxSizeMB: 100,
  allowLan: false,
  ports: [5000, 5010],
  passive: "auto",
};
