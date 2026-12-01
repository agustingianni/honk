/**
 * Image previews in the chat (#31): a dim placeholder line under each image link, and
 * an overlay that shows the image. Nothing is downloaded until you ask: a click on the
 * placeholder, Ctrl+O, or /preview. See src/images/fetchImage.ts for the checks on the
 * download.
 *
 *   12:04 olaf | look at this https://i.example.com/cat.png
 *              | [image] cat.png  (click to view)
 *
 * The image shows in an overlay, not in the chat log. OpenTUI documents that text
 * covers an image in whole cells, and that a large Kitty image can take a few frames to
 * arrive, so a picture inside a scrolling log would flicker and tear.
 */

import { type NativeImage, RGBA } from "@opentui/core";
import { useKeyboard, useRenderer } from "@opentui/react";
import { createContext, useContext, useEffect, useState } from "react";
import { decodeImage, type Rgb } from "../images/decodeImage.ts";
import { type FetchedImage, fetchImage, PreviewError } from "../images/fetchImage.ts";
import { imageLinks, imageName, mayHaveImageLink } from "../images/links.ts";
import { FORMAT_NAMES, type ImageHeader } from "../images/sniff.ts";
import { isTalkKind } from "../irc/readMarker.ts";
import { withoutControls } from "../safeText.ts";
import { theme } from "../theme.ts";
import type { ChatMessage, ImageProtocol } from "../types.ts";
import { Clickable, LEFT_BUTTON, useGuardedClick } from "./Clickable.tsx";
import { cellWidth, truncate } from "./display.ts";
import { plainSegments } from "./format.tsx";
import { glyphs } from "./glyphs.ts";

/** What the chat needs to offer previews. No provider: previews are off, and no placeholder shows. */
export interface ImagePreviewActions {
  /** Opens the overlay for an image link. */
  open: (href: string) => void;
  /** Mouse capture is on, so a click on the placeholder reaches honk. */
  mouse: boolean;
}

export const ImagePreviewContext = createContext<ImagePreviewActions | null>(null);

/** What /preview and Ctrl+O say when "images.preview" is "off". */
export const PREVIEWS_OFF_TEXT =
  'Image previews are off. To turn them on, set "images": {"preview": "click"} in the config.';
/** What /preview alone and Ctrl+O say when the buffer has no image link. */
export const NO_IMAGE_LINK_TEXT = "No image link in this buffer. Type /preview <url> to show one.";

/** The image links a chat line gets placeholders for, from its parsed `segments`. None when previews are off. */
export function useImageLinks(text: string, segments: readonly { href?: string }[] | undefined): string[] {
  const previewsOn = useContext(ImagePreviewContext) !== null;
  return previewsOn && segments && mayHaveImageLink(text) ? imageLinks(segments) : [];
}

/** The last image link in these chat lines, newest first, or undefined. For Ctrl+O and /preview alone. */
export function newestImageLink(messages: readonly ChatMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const { kind, text } = messages[i]!;
    // The cheap test first: most lines have no image link, and a buffer holds thousands.
    if (!isTalkKind(kind) || !mayHaveImageLink(text)) continue;
    // Every link of the line, not only the ones with a placeholder.
    const links = imageLinks(plainSegments(text), Infinity);
    if (links.length > 0) return links.at(-1);
  }
  return undefined;
}

/** The placeholder lines under a chat line, one per image link in `links`. */
export function ImageLinkLines({ links, lineId }: { links: readonly string[]; lineId: string }) {
  const preview = useContext(ImagePreviewContext);
  const guarded = useGuardedClick();
  if (!preview) return null;
  const how = preview.mouse ? "click to view" : "Ctrl+O shows the newest";
  return (
    <>
      {links.map((href) => (
        <Clickable key={href} {...guarded(LEFT_BUTTON, `${lineId} ${href}`, () => preview.open(href))}>
          {(hovered) => (
            // Not selectable: a copy of the chat holds only what people wrote.
            <text fg={theme.fgMuted} wrapMode="none" selectable={false}>
              {hovered ? <u>[image] {truncate(imageName(href), 40)}</u> : `[image] ${truncate(imageName(href), 40)}`}
              {`  (${how})`}
            </text>
          )}
        </Clickable>
      ))}
    </>
  );
}

/**
 * Downloaded images, by URL, so opening the same one again makes no new request. At
 * most CACHE_BYTES in all, so closed previews do not keep much memory.
 */
const CACHE_BYTES = 16 * 1024 * 1024;
const cache = new Map<string, FetchedImage>();
let cachedBytes = 0;

/** fetchImage, through the cache. */
async function loadImage(href: string, signal: AbortSignal): Promise<FetchedImage> {
  const hit = cache.get(href);
  if (hit) {
    // Most recent last.
    cache.delete(href);
    cache.set(href, hit);
    return hit;
  }
  const fetched = await fetchImage(href, { signal });
  cache.set(href, fetched);
  cachedBytes += fetched.bytes.length;
  // The oldest go first; the newest stays even when it alone is over the limit.
  for (const [key, old] of cache) {
    if (cachedBytes <= CACHE_BYTES || key === href) break;
    cache.delete(key);
    cachedBytes -= old.bytes.length;
  }
  return fetched;
}

type OverlayState =
  | { kind: "loading" }
  | { kind: "error"; text: string }
  | { kind: "ready"; image: NativeImage; header: ImageHeader; bytes: number };

function sizeText(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The host of a link, for the caption: "i.example.com". */
function hostName(href: string): string {
  try {
    return withoutControls(new URL(href).hostname);
  } catch {
    return "";
  }
}

/** The size of a cell in pixels, when the terminal does not say. Most fonts are about 1 by 2. */
const DEFAULT_CELL = { width: 8, height: 16 };

/**
 * How many cells an image of `width` x `height` pixels takes: its own size at the
 * terminal's cell size, but never more than the room in the box. So a small image is
 * not stretched up and blurred, and a large one shrinks to fit. OpenTUI then keeps its
 * shape inside these cells.
 *
 *   imageCells({ width: 240, height: 160 }, { width: 70, height: 20 }, { width: 8, height: 16 })
 *     -> { width: 30, height: 10 }
 */
export function imageCells(
  image: { width: number; height: number },
  room: { width: number; height: number },
  cell: { width: number; height: number },
): { width: number; height: number } {
  return {
    width: Math.max(1, Math.min(room.width, Math.round(image.width / cell.width))),
    height: Math.max(1, Math.min(room.height, Math.round(image.height / cell.height))),
  };
}

const HINT = "any key closes";

/**
 * The caption under the image, fit into `width` cells. When it does not fit, parts go in
 * this order: the hint, the size and type, the host. The hint comes back when a shorter
 * text leaves room for it. Only the file name is ever cut, at
 * its end with "...", so no word is cut in the middle.
 *
 *   overlayCaption("wide.png", "725 x 380 PNG, 67 KB", "github.com", 80)
 *     -> { text: "wide.png  725 x 380 PNG, 67 KB, from github.com", hint: "any key closes" }
 *   overlayCaption("wide.png", "725 x 380 PNG, 67 KB", "github.com", 50)
 *     -> { text: "wide.png  725 x 380 PNG, 67 KB, from github.com", hint: "" }
 */
export function overlayCaption(
  name: string,
  details: string | undefined,
  host: string,
  width: number,
): { text: string; hint: string } {
  const texts = [
    ...(details ? [`${name}  ${details}, from ${host}`] : []),
    `${name}  from ${host}`,
    name,
  ];
  for (const text of texts) {
    // The hint needs one space before it.
    if (cellWidth(text) + 1 + HINT.length <= width) return { text, hint: HINT };
    if (cellWidth(text) <= width) return { text, hint: "" };
  }
  return { text: truncate(name, width), hint: "" };
}

/** A theme color, such as "#1e1e2e", as 0 to 255 for red, green and blue. */
function rgbOf(hex: string): Rgb {
  const [r, g, b] = RGBA.fromHex(hex).toInts();
  return [r, g, b];
}

/**
 * The image of `href` in a box over the chat, about 75% of the screen. It loads when it
 * opens, and stops loading when it closes. Any key closes it, and so does a click on it.
 * App stops its own keys while it is open.
 */
export function ImageOverlay({
  href,
  protocol,
  screenWidth,
  screenHeight,
  onClose,
  load = loadImage,
}: {
  href: string;
  protocol: ImageProtocol;
  screenWidth: number;
  screenHeight: number;
  onClose: () => void;
  /** For tests. */
  load?: (href: string, signal: AbortSignal) => Promise<FetchedImage>;
}) {
  const [state, setState] = useState<OverlayState>({ kind: "loading" });
  useKeyboard(() => onClose());
  const guarded = useGuardedClick();
  const renderer = useRenderer();
  // The box's own color shows through the transparent parts of the image.
  const background = theme.bgOverlay;

  useEffect(() => {
    const controller = new AbortController();
    let image: NativeImage | undefined;
    setState({ kind: "loading" });
    load(href, controller.signal)
      .then((fetched) => {
        if (controller.signal.aborted) return;
        image = decodeImage(fetched.bytes, rgbOf(background));
        setState({ kind: "ready", image, header: fetched.header, bytes: fetched.bytes.length });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        // Only honk's own sentences: an unknown error's text could come from anywhere.
        setState({ kind: "error", text: err instanceof PreviewError ? err.message : "honk could not show the image." });
      });
    return () => {
      controller.abort();
      image?.dispose();
    };
  }, [href, load, background]);

  const width = Math.max(20, Math.floor(screenWidth * 0.75));
  const height = Math.max(8, Math.floor(screenHeight * 0.75));
  const name = truncate(imageName(href), 40);
  const host = hostName(href);
  const details =
    state.kind === "ready"
      ? `${state.header.width} x ${state.header.height} ${FORMAT_NAMES[state.header.format]}, ${sizeText(state.bytes)}`
      : undefined;
  // Inside the border and the padding.
  const caption = overlayCaption(name, details, host, width - 4);
  // The terminal's cell size in pixels, from its pixel size when it reports one.
  const resolution = renderer.resolution;
  const cell =
    resolution && renderer.terminalWidth > 0 && renderer.terminalHeight > 0
      ? { width: resolution.width / renderer.terminalWidth, height: resolution.height / renderer.terminalHeight }
      : DEFAULT_CELL;
  const cells =
    state.kind === "ready" ? imageCells(state.header, { width: width - 2, height: height - 3 }, cell) : undefined;

  return (
    <box
      position="absolute"
      top={Math.floor((screenHeight - height) / 2)}
      left={Math.floor((screenWidth - width) / 2)}
      width={width}
      height={height}
      zIndex={200}
      flexDirection="column"
      backgroundColor={background}
      border
      borderStyle="rounded"
      customBorderChars={glyphs.border}
      borderColor={theme.borderOverlay}
      {...guarded(LEFT_BUTTON, "image overlay", onClose)}
    >
      <box flexGrow={1} alignItems="center" justifyContent="center">
        {state.kind === "ready" ? (
          <image source={state.image} fit="fit" protocol={protocol} width={cells!.width} height={cells!.height} />
        ) : state.kind === "error" ? (
          <text fg={theme.red} paddingLeft={1} paddingRight={1}>
            {state.text}
          </text>
        ) : (
          <text fg={theme.fgMuted}>{`Loading ${name} from ${host}...`}</text>
        )}
      </box>
      <box height={1} flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
        <text fg={theme.fgSecondary} wrapMode="none" flexShrink={1}>
          {caption.text}
        </text>
        {caption.hint && (
          <text fg={theme.fgMuted} flexShrink={0}>
            {caption.hint}
          </text>
        )}
      </box>
    </box>
  );
}
