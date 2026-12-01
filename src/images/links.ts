/**
 * Which links in a message look like images, and the name a placeholder line shows for
 * one. Nothing here touches the network: the guess is from the link's text.
 *
 *   imageLinks(parseIrcText("look https://i.example.com/cat.png and https://example.com/"))
 *     -> ["https://i.example.com/cat.png"]
 *   imageName("https://i.example.com/a/cat%20photo.jpg?w=200") -> "cat photo.jpg"
 */

import { withoutControls } from "../safeText.ts";

const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp)$/i;

/** The most placeholder lines one message gets. */
const MAX_IMAGE_LINKS = 3;

/** True when the link's path ends like an image file: ".png", ".jpg", ".jpeg", ".gif" or ".webp". */
function isImageLink(href: string): boolean {
  try {
    return IMAGE_PATH.test(new URL(href).pathname);
  } catch {
    return false;
  }
}

/**
 * The image links among the segments of a chat line (see parseIrcText), in order, each
 * once, at most `max` (MAX_IMAGE_LINKS, for the placeholder lines). Only links the chat
 * shows as links count: safeLinkUrl has checked their `href`.
 */
export function imageLinks(segments: readonly { href?: string }[], max = MAX_IMAGE_LINKS): string[] {
  const found: string[] = [];
  for (const { href } of segments) {
    if (href && isImageLink(href) && !found.includes(href)) found.push(href);
    if (found.length === max) break;
  }
  return found;
}

/** A quick test before a line is parsed: false when it can't hold an image link. */
export const mayHaveImageLink = (text: string): boolean => /\.(?:png|jpe?g|gif|webp)\b/i.test(text);

/**
 * The file name of an image link, decoded, without control characters: "%1B]0;evil%07"
 * in a link becomes "]0;evil", never an escape. The UI cuts it to fit.
 */
export function imageName(href: string): string {
  let name: string;
  try {
    const path = new URL(href).pathname;
    name = path.slice(path.lastIndexOf("/") + 1);
    try {
      name = decodeURIComponent(name);
    } catch {
      // A broken escape such as "%E0": keep the encoded name.
    }
  } catch {
    name = href;
  }
  return withoutControls(name).replace(/[\t\n]/g, " ") || "image";
}
