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

import { type NativeImage, resolveImageRenderProtocol, RGBA } from "@opentui/core";
import { useKeyboard, useRenderer } from "@opentui/react";
import { keyOr } from "../keys.ts";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { decodeImage, type Rgb } from "../images/decodeImage.ts";
import { type FetchedImage, fetchImage, PreviewError } from "../images/fetchImage.ts";
import { imageLinks, imageName, mayHaveImageLink } from "../images/links.ts";
import { FORMAT_NAMES, type ImageHeader } from "../images/sniff.ts";
import type { SocksProxy } from "../irc/protocol/socks5.ts";
import { isTalkKind } from "../irc/readMarker.ts";
import { withoutControls } from "../safeText.ts";
import { theme } from "../theme.ts";
import type { ChatMessage, ImageProtocol } from "../types.ts";
import { Clickable, type GuardedHandlers, LEFT_BUTTON, useBackdropClose, useGuardedClick } from "./Clickable.tsx";
import { borderProps, cellWidth, truncate } from "./display.ts";
import { plainSegments } from "./format.tsx";

/** What the chat needs to offer previews. No provider: previews are off, and no placeholder shows. */
interface ImagePreviewActions {
  /** Opens the overlay for an image link. */
  open: (href: string) => void;
  /** Mouse capture is on, so a click on the placeholder reaches honk. */
  mouse: boolean;
  /** The guarded click of one placeholder. See ImagePreviewProvider. */
  click: (key: string, act: () => void) => GuardedHandlers;
  /** Previews are off for the Server on screen, such as an onion (#512): `open` says why. */
  offHere: boolean;
}

const ImagePreviewContext = createContext<ImagePreviewActions | null>(null);

/**
 * Turns previews on for the chat below it: `open` opens the overlay for a link. Without
 * `open`, previews are off and no placeholder shows.
 *
 * All placeholders share one guarded click. A click waits DOUBLE_CLICK_MS, as on a link,
 * and any press on a placeholder in that time cancels it. So a double-click opens
 * nothing, even when a new line moves the rows between the two presses and the second
 * press lands on someone else's link.
 */
export function ImagePreviewProvider({
  open,
  mouse,
  offHere,
  children,
}: {
  open: ((href: string) => void) | undefined;
  mouse: boolean;
  offHere: boolean;
  children: ReactNode;
}) {
  const guarded = useGuardedClick({ waitForDoubleClick: true });
  // The latest guard, behind a stable function, so the rows do not render again each time.
  const latest = useRef(guarded);
  latest.current = guarded;
  const click = useCallback(
    (key: string, act: () => void) => latest.current(LEFT_BUTTON, key, act),
    [],
  );
  const value = useMemo(() => (open ? { open, mouse, click, offHere } : null), [open, mouse, click, offHere]);
  return <ImagePreviewContext.Provider value={value}>{children}</ImagePreviewContext.Provider>;
}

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
  if (!preview) return null;
  const how = preview.offHere ? "previews are off for this server" : preview.mouse ? "click to view" : `${keyOr("preview")} shows the newest`;
  return (
    <>
      {links.map((href) => (
        <Clickable key={href} {...preview.click(`${lineId} ${href}`, () => preview.open(href))}>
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

/**
 * fetchImage, through the cache, and through `proxy` when the Server has one (#512). The
 * cache is by URL alone: a hit makes no request, so it can't go around a proxy.
 */
async function loadImage(href: string, signal: AbortSignal, proxy?: SocksProxy): Promise<FetchedImage> {
  const hit = cache.get(href);
  if (hit) {
    // Most recent last.
    cache.delete(href);
    cache.set(href, hit);
    return hit;
  }
  const fetched = await fetchImage(href, { signal, ...(proxy ? { proxy } : {}) });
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
  /** `url`: where the image came from, after redirects. */
  | { kind: "ready"; image: NativeImage; header: ImageHeader; bytes: number; url: string };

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
/** Half blocks draw 1 x 2 image pixels in a cell. */
const BLOCK_CELL = { width: 1, height: 2 };
/**
 * A cell this many pixels tall or more is on a HiDPI screen, where one image pixel takes
 * 2 x 2 screen pixels, as in a browser. At 1x, cells are about 14 to 24 pixels tall.
 */
const HIDPI_CELL_HEIGHT = 28;

/** The last cell size the terminal reported. It survives a resize, when the terminal is asked again. */
let knownCell: { width: number; height: number } | undefined;

/**
 * The size, in image pixels, of one cell as `protocol` draws it. For Kitty and Sixel it
 * is the terminal's cell size in screen pixels (halved on a HiDPI screen), from the
 * pixel size the terminal reports, or the last one it reported, or DEFAULT_CELL.
 *
 *   cellPixels("blocks", null, 100, 30) -> { width: 1, height: 2 }
 *   cellPixels("kitty", { width: 1600, height: 1020 }, 100, 30) -> { width: 8, height: 17 }
 *     (cells of 16 x 34 screen pixels: a HiDPI screen, so halved)
 */
export function cellPixels(
  protocol: "kitty" | "sixel" | "blocks",
  resolution: { width: number; height: number } | null,
  columns: number,
  rows: number,
): { width: number; height: number } {
  if (protocol === "blocks") return BLOCK_CELL;
  if (resolution && columns > 0 && rows > 0) {
    knownCell = { width: resolution.width / columns, height: resolution.height / rows };
  }
  const cell = knownCell ?? DEFAULT_CELL;
  const scale = cell.height >= HIDPI_CELL_HEIGHT ? 2 : 1;
  return { width: cell.width / scale, height: cell.height / scale };
}

/**
 * How many cells an image of `width` x `height` pixels takes: its own size at `cell`
 * pixels a cell, but never more than the room in the box. Both sides scale by one
 * factor, so the cells keep the image's shape. A small image is not stretched up and
 * blurred, and a large one shrinks to fit.
 *
 *   imageCells({ width: 240, height: 160 }, { width: 70, height: 20 }, { width: 8, height: 16 })
 *     -> { width: 30, height: 10 }
 */
export function imageCells(
  image: { width: number; height: number },
  room: { width: number; height: number },
  cell: { width: number; height: number },
): { width: number; height: number } {
  const columns = image.width / cell.width;
  const rows = image.height / cell.height;
  const scale = Math.min(1, room.width / columns, room.height / rows);
  return {
    width: Math.max(1, Math.min(room.width, Math.round(columns * scale))),
    height: Math.max(1, Math.min(room.height, Math.round(rows * scale))),
  };
}

const HINT = "any key closes";
const ASK_HINT = "Enter loads it, any other key closes";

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
  hint = HINT,
): { text: string; hint: string } {
  const texts = [
    ...(details ? [`${name}  ${details}, from ${host}`] : []),
    `${name}  from ${host}`,
    name,
  ];
  for (const text of texts) {
    const cells = cellWidth(text);
    // The hint needs one space before it.
    if (cells + 1 + hint.length <= width) return { text, hint };
    if (cells <= width) return { text, hint: "" };
  }
  return { text: truncate(name, width), hint: "" };
}

/** The first of `texts` that fits into `width` cells, or the last one cut to fit. */
function firstThatFits(texts: readonly string[], width: number): string {
  return texts.find((text) => cellWidth(text) <= width) ?? truncate(texts.at(-1)!, width);
}

/** A theme color, such as "#1e1e2e", as 0 to 255 for red, green and blue. */
function rgbOf(hex: string): Rgb {
  const [r, g, b] = RGBA.fromHex(hex).toInts();
  return [r, g, b];
}

/** The host the image came from, and the link's host when a redirect led elsewhere. */
export function hostsText(href: string, servedFrom: string | undefined): string {
  const link = hostName(href);
  const served = servedFrom === undefined ? link : hostName(servedFrom);
  return served === link ? link : `${served} via ${link}`;
}

/**
 * The image of `href` in a box over the chat, about 75% of the screen. It loads when it
 * opens, and stops loading when it closes. With `ask`, it first shows the name and host
 * and loads only after Enter. Any other key closes it, and so does a click anywhere: a
 * backdrop over the whole screen takes the clicks, so nothing under the box reacts.
 */
export function ImageOverlay({
  href,
  ask = false,
  protocol,
  screenWidth,
  screenHeight,
  onClose,
  proxy,
  load = loadImage,
}: {
  href: string;
  /** honk picked the link, not you (Ctrl+O, /preview alone): ask before loading it. */
  ask?: boolean;
  protocol: ImageProtocol;
  screenWidth: number;
  screenHeight: number;
  onClose: () => void;
  /** The proxy of the Server the link came from: the image loads through it (#512). */
  proxy?: SocksProxy;
  /** For tests. */
  load?: (href: string, signal: AbortSignal, proxy?: SocksProxy) => Promise<FetchedImage>;
}) {
  const [asking, setAsking] = useState(ask);
  const [state, setState] = useState<OverlayState>({ kind: "loading" });
  useKeyboard((key) => {
    if (asking && (key.name === "return" || key.name === "enter")) setAsking(false);
    else onClose();
  });
  const backdrop = useBackdropClose(onClose, { button: LEFT_BUTTON });
  const renderer = useRenderer();
  // The terminal reports its pixel size after a start or a resize, without a React
  // render. Look again a few times while it has not answered.
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (renderer.resolution || tries >= 8) return;
    const timer = setTimeout(() => setTries((n) => n + 1), 250);
    return () => clearTimeout(timer);
  }, [renderer, tries]);

  useEffect(() => {
    if (asking) return;
    setState({ kind: "loading" });
    const controller = new AbortController();
    let image: NativeImage | undefined;
    load(href, controller.signal, proxy)
      .then((fetched) => {
        if (controller.signal.aborted) return;
        // The box's own color shows through the transparent parts of the image.
        image = decodeImage(fetched.bytes, rgbOf(theme.bgOverlay));
        setState({ kind: "ready", image, header: fetched.header, bytes: fetched.bytes.length, url: fetched.url });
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
  }, [href, load, asking, proxy]);

  const width = Math.max(20, Math.floor(screenWidth * 0.75));
  const height = Math.max(8, Math.floor(screenHeight * 0.75));
  const name = truncate(imageName(href), 40);
  const host = hostsText(href, state.kind === "ready" ? state.url : undefined);
  const details =
    state.kind === "ready"
      ? `${state.header.width} x ${state.header.height} ${FORMAT_NAMES[state.header.format]}, ${sizeText(state.bytes)}`
      : undefined;
  // Inside the border and the padding.
  const inner = width - 4;
  // While asking, the body says what Enter does, so the caption has no hint.
  const caption = overlayCaption(name, details, host, inner, asking ? "" : HINT);
  // The protocol OpenTUI will really use: "auto" becomes one of the three.
  const resolution = renderer.resolution;
  const drawn = resolveImageRenderProtocol(protocol, renderer.capabilities, resolution !== null);
  const cell = cellPixels(drawn, resolution, screenWidth, screenHeight);
  const room = { width: width - 2, height: height - 3 };

  return (
    <box
      position="absolute"
      top={0}
      left={0}
      width={screenWidth}
      height={screenHeight}
      zIndex={200}
      alignItems="center"
      justifyContent="center"
      {...backdrop}
    >
      <box
        width={width}
        height={height}
        flexDirection="column"
        backgroundColor={theme.bgOverlay}
        {...borderProps("rounded")}
        borderColor={theme.borderOverlay}
      >
        <box flexGrow={1} alignItems="center" justifyContent="center">
          {state.kind === "ready" ? (
            <image source={state.image} fit="fit" protocol={protocol} {...imageCells(state.header, room, cell)} />
          ) : state.kind === "error" ? (
            <text fg={theme.red} paddingLeft={1} paddingRight={1}>
              {state.text}
            </text>
          ) : asking ? (
            <box flexDirection="column" alignItems="center">
              <text fg={theme.fgPrimary}>
                {firstThatFits([`Load ${name} from ${host}?`, `Load ${name}?`, "Load it?"], inner)}
              </text>
              <text fg={theme.fgMuted}>{firstThatFits([ASK_HINT, "Enter loads it", "Enter"], inner)}</text>
            </box>
          ) : (
            <text fg={theme.fgMuted}>
              {firstThatFits([`Loading ${name} from ${host}...`, `Loading ${name}...`, "Loading..."], inner)}
            </text>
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
    </box>
  );
}
