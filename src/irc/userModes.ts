/**
 * Your own user modes, as letters, from 221 and the MODE lines on your nick. Only
 * letters count: a mode is a letter, and the server sends this text, so nothing else
 * reaches the status bar.
 *
 *   userModesOf("+iwx")            -> "iwx"
 *   applyUserModes("iw", "-i+x")   -> "wx"
 */

/** The mode letters of a 221 reply, such as "+iwx" -> "iwx". */
export function userModesOf(reply: string): string {
  return applyUserModes("", reply);
}

/**
 * `modes` after the change `change`, such as "+i" or "-i+w". A letter added again keeps
 * its place; a new one goes at the end. Arguments after the change, such as a server
 * notice mask, are not part of it.
 */
export function applyUserModes(modes: string, change: string): string {
  let out = modes;
  let add = true;
  for (const ch of change) {
    if (ch === "+" || ch === "-") add = ch === "+";
    else if (!/^[A-Za-z]$/.test(ch)) continue;
    else if (add && !out.includes(ch)) out += ch;
    else if (!add) out = out.replace(ch, "");
  }
  return out;
}
