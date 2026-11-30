// Run by sts.test.ts in two processes at once: 200 sets on one sts.json.
import { fileStsStore } from "./sts.ts";

const [path, who] = process.argv.slice(2);
const store = fileStsStore(path!);
const now = Date.now();
for (let i = 0; i < 200; i++) store.set(`${who}${i}.example`, { port: 6697, duration: 86400, expiresAt: now + 86_400_000 });
