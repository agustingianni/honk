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

import type { NativeImage } from "@opentui/core";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { decodeImage } from "../images/decodeImage.ts";
import { type FetchedImage, fetchImage, PreviewError } from "../images/fetchImage.ts";
import { imageLinks, imageName } from "../images/links.ts";
import type { ImageFormat } from "../images/sniff.ts";
import { withoutControls } from "../safeText.ts";
import { theme } from "../theme.ts";
import type { ImageProtocol } from "../types.ts";
import { Clickable, useGuardedClick } from "./Clickable.tsx";
import { glyphs } from "./glyphs.ts";

/** What the chat needs to offer previews. No provider: previews are off, and no placeholder shows. */
export interface ImagePreviewActions {
  /** Opens the overlay for an image link. */
  open: (href: string) => void;
  /** Mouse capture is on, so a click on the placeholder reaches honk. */
  mouse: boolean;
}

export const ImagePreviewContext = createContext<ImagePreviewActions | null>(null);

const LEFT_BUTTON = 0;

/**
 * The placeholder lines under a chat line with image links, one per link. Nothing
 * when previews are off.
 */
export function ImageLinkLines({ text, lineId }: { text: string; lineId: string }) {
  const preview = useContext(ImagePreviewContext);
  const links = useMemo(() => (preview ? imageLinks(text) : []), [preview !== null, text]);
  const guarded = useGuardedClick();
  if (!preview || links.length === 0) return null;
  const how = preview.mouse ? "click to view" : "Ctrl+O shows the newest";
  return (
    <>
      {links.map((href) => (
        <Clickable key={href} {...guarded(LEFT_BUTTON, `${lineId} ${href}`, () => preview.open(href))}>
          {(hovered) => (
            <text fg={theme.fgMuted} wrapMode="none">
              {hovered ? <u>[image] {imageName(href)}</u> : `[image] ${imageName(href)}`}
              {`  (${how})`}
            </text>
          )}
        </Clickable>
      ))}
    </>
  );
}

/**
 * Downloaded images, by URL, so opening the same one again makes no new request. Only
 * the last few: each may be up to 10 MB.
 */
const CACHE_SIZE = 4;
const cache = new Map<string, FetchedImage>();

/** fetchImage, through the cache. */
export async function loadImage(href: string, signal: AbortSignal): Promise<FetchedImage> {
  const hit = cache.get(href);
  if (hit) {
    // Most recent last.
    cache.delete(href);
    cache.set(href, hit);
    return hit;
  }
  const fetched = await fetchImage(href, { signal });
  cache.set(href, fetched);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return fetched;
}

/** Empties the cache. For tests. */
export function clearImageCache(): void {
  cache.clear();
}

type OverlayState =
  | { kind: "loading" }
  | { kind: "error"; text: string }
  | { kind: "ready"; image: NativeImage; format: ImageFormat; width: number; height: number; bytes: number };

const FORMAT_NAMES: Readonly<Record<ImageFormat, string>> = { png: "PNG", jpeg: "JPEG", gif: "GIF", webp: "WebP" };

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

/**
 * The image of `href` in a box over the chat, about 75% of the screen. It loads when it
 * opens, and stops loading when it closes. Any key closes it (App handles the keys), and
 * so does a click on it.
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

  useEffect(() => {
    const controller = new AbortController();
    let image: NativeImage | undefined;
    setState({ kind: "loading" });
    load(href, controller.signal)
      .then((fetched) => {
        if (controller.signal.aborted) return;
        image = decodeImage(fetched.bytes);
        setState({ kind: "ready", image, format: fetched.header.format, width: fetched.header.width, height: fetched.header.height, bytes: fetched.bytes.length });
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
  }, [href, load]);

  const width = Math.max(20, Math.floor(screenWidth * 0.75));
  const height = Math.max(8, Math.floor(screenHeight * 0.75));
  const name = imageName(href);
  const host = hostName(href);
  const caption =
    state.kind === "ready"
      ? `${name}  ${state.width} x ${state.height} ${FORMAT_NAMES[state.format]}, ${sizeText(state.bytes)}, from ${host}`
      : name;

  return (
    <box
      position="absolute"
      top={Math.floor((screenHeight - height) / 2)}
      left={Math.floor((screenWidth - width) / 2)}
      width={width}
      height={height}
      zIndex={200}
      flexDirection="column"
      backgroundColor={theme.bgOverlay}
      border
      borderStyle="rounded"
      customBorderChars={glyphs.border}
      borderColor={theme.borderOverlay}
      onMouseUp={onClose}
    >
      <box flexGrow={1} alignItems="center" justifyContent="center">
        {state.kind === "ready" ? (
          <image source={state.image} fit="fit" protocol={protocol} width={width - 2} height={height - 3} />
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
          {caption}
        </text>
        <text fg={theme.fgMuted} flexShrink={0}>
          {" any key closes"}
        </text>
      </box>
    </box>
  );
}
