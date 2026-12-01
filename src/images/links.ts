/**
 * Which links in a message look like images, and the short name a placeholder line
 * shows for one. Nothing here touches the network: the guess is from the link's text.
 *
 *   imageLinks("look https://i.example.com/cat.png and https://example.com/")
 *     -> ["https://i.example.com/cat.png"]
 *   imageName("https://i.example.com/a/cat%20photo.jpg?w=200") -> "cat photo.jpg"
 */

import { withoutControls } from "../safeText.ts";
import { plainSegments } from "../ui/format.tsx";

const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp)$/i;

/** The most placeholder lines one message gets. */
export const MAX_IMAGE_LINKS = 3;

/** True when the link's path ends like an image file: ".png", ".jpg", ".jpeg", ".gif" or ".webp". */
export function isImageLink(href: string): boolean {
  try {
    return IMAGE_PATH.test(new URL(href).pathname);
  } catch {
    return false;
  }
}

/**
 * The image links in a chat line, in order, each once, at most MAX_IMAGE_LINKS. The
 * links are the ones the chat shows as links, already checked by safeLinkUrl.
 */
export function imageLinks(text: string): string[] {
  const found: string[] = [];
  for (const { href } of plainSegments(text)) {
    if (href && isImageLink(href) && !found.includes(href)) found.push(href);
    if (found.length === MAX_IMAGE_LINKS) break;
  }
  return found;
}

/**
 * The file name of an image link, decoded, without control characters, and at most
 * `max` characters: "%1B]0;evil%07" in a link becomes "]0;evil", never an escape.
 */
export function imageName(href: string, max = 40): string {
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
  name = withoutControls(name).replace(/[\t\n]/g, " ");
  return name.length > max ? `${name.slice(0, max - 3)}...` : name || "image";
}

/** The last image link in these chat lines, newest first, or undefined. For Ctrl+O and /preview alone. */
export function newestImageLink(messages: readonly { kind: string; text: string }[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.kind !== "message" && msg.kind !== "action" && msg.kind !== "notice") continue;
    const links = imageLinks(msg.text);
    if (links.length > 0) return links.at(-1);
  }
  return undefined;
}
