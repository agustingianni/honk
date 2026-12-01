/**
 * Your own user modes, as letters, from 221 and the MODE lines on your nick. Only
 * letters count: a mode is a letter, and the server sends this text, so nothing else
 * reaches the status bar.
 *
 *   userModesOf("+iwx")            -> "iwx"
 *   applyUserModes("iw", "-i+x")   -> "wx"
 */

import { parseModes } from "./protocol/channels.ts";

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
  for (const { add, mode } of parseModes([change], "", "")) {
    if (!/^[A-Za-z]$/.test(mode)) continue;
    if (add && !out.includes(mode)) out += mode;
    else if (!add) out = out.replace(mode, "");
  }
  return out;
}
