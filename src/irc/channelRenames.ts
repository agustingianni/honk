/**
 * The channels of one Server that the server renamed (IRCv3 draft/channel-rename), so
 * a config that still names the old channel joins the new one at the next start:
 *
 *   { "#honk": "#goose" }   config "channels": ["#honk"] -> honk joins #goose
 *
 * honk saves them in state.json (see src/state.ts). Each value is a final name: a
 * second rename (#goose -> #duck) updates "#honk" too, and a new name is never also an
 * old one, so a lookup takes one step. `fold` is the Server's name key (nameKey).
 */
export type ChannelRenames = Readonly<Record<string, string>>;

type Fold = (name: string) => string;

/** `renames` after a rename of `from` to `to`. */
export function withRename(renames: ChannelRenames, from: string, to: string, fold: Fold): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [old, now] of Object.entries(renames)) {
    // #a -> #b, then #b -> #a: #a is a live name again.
    if (fold(old) === fold(to)) continue;
    result[old] = fold(now) === fold(from) ? to : now;
  }
  // A rename that only changes case needs no entry: the server folds names too.
  if (fold(from) !== fold(to)) result[from] = to;
  return result;
}

/** `renames` without `name`: you joined that name yourself, so it is wanted as it is. */
export function withoutRename(renames: ChannelRenames, name: string, fold: Fold): Record<string, string> {
  return Object.fromEntries(Object.entries(renames).filter(([old]) => fold(old) !== fold(name)));
}

/** The name `name` has now: its new name if it was renamed, else itself. */
export function renamedName(renames: ChannelRenames, name: string, fold: Fold): string {
  const key = fold(name);
  for (const [old, now] of Object.entries(renames)) if (fold(old) === key) return now;
  return name;
}
