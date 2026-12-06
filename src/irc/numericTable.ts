/**
 * The numeric replies that the modules of one server handle, by code. The manager looks
 * a numeric up here before its own switch (see onNumericLine):
 *
 *   const table = numericTable(whois.numerics);
 *   table.get("311")?.(["alice", "~alice", "fake.host", "*", "Alice"])  -> true
 *
 * A handler gets the params after your nick. It returns true when the numeric was its to
 * handle. False passes the numeric on: to the manager's switch, then to the generic
 * numeric display. So a module may share a numeric: 301 is a WHOIS line only inside a
 * WHOIS reply, and the "is away" of a DM otherwise.
 */
export type NumericHandler = (args: readonly string[]) => boolean;

/** The numerics of one module: `{ "311": (args) => ..., "318": (args) => ... }`. */
export type NumericHandlers = Readonly<Record<string, NumericHandler>>;

/** One table from the numerics of each module. A numeric has one handler: two modules must not both take it. */
export function numericTable(...modules: readonly NumericHandlers[]): ReadonlyMap<string, NumericHandler> {
  const table = new Map<string, NumericHandler>();
  for (const handlers of modules) {
    for (const [code, handler] of Object.entries(handlers)) {
      if (table.has(code)) throw new Error(`Two modules handle the numeric ${code}.`);
      table.set(code, handler);
    }
  }
  return table;
}
