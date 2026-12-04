import type { ScrollBoxRenderable } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useMemo, useRef, type RefObject } from "react";
import { type Frames, SmoothScroll } from "./smoothScroll.ts";

/** Rows per turn of the mouse wheel. */
const WHEEL_LINES = 3;

/**
 * The scrollbox moves no rows for the wheel itself: SmoothScroll moves them a few per
 * frame. The scrollbox still takes the wheel event, so the pane around it does not
 * scroll too.
 */
const NO_WHEEL_STEP = { tick: () => 0, reset: () => {} };

/**
 * Slides the scrollbox in `scrollRef` a few rows per frame (see smoothScroll.ts).
 * `scrollboxProps` make the mouse wheel slide it. For a key, `slide(rows)` slides it
 * by rows (negative is up), and `slidePage(direction)` by half the visible rows:
 *
 *   const { scrollboxProps, slide, slidePage } = useSmoothScroll(scrollRef);
 *   <scrollbox ref={scrollRef} {...scrollboxProps}>
 *   slide(-3);       // Shift+Up
 *   slidePage(-1);   // PageUp
 *
 * `frames` runs the steps: the renderer's frames by default, and a queue a test runs by
 * hand (manualFrames). `onEnd` runs when a slide ends (see SmoothScroll.onEnd).
 */
export function useSmoothScroll(
  scrollRef: RefObject<ScrollBoxRenderable | null>,
  frames?: Frames,
  onEnd?: () => void,
) {
  const renderer = useRenderer();
  const scrollerRef = useRef<SmoothScroll | null>(null);
  scrollerRef.current ??= new SmoothScroll(
    () => scrollRef.current,
    frames ?? {
      // -1: the renderer cannot draw, and no frame will come.
      request: (fn) => {
        const handle = renderer.requestAnimationFrame(fn);
        return handle === -1 ? null : handle;
      },
      cancel: (handle) => renderer.cancelAnimationFrame(handle as number),
    },
  );
  const scroller = scrollerRef.current;
  scroller.onEnd = onEnd ?? null;
  return useMemo(
    () => ({
      scrollboxProps: {
        scrollAcceleration: NO_WHEEL_STEP,
        onMouseScroll: (event: { scroll?: { direction?: string; delta?: number } }) => {
          const direction = event.scroll?.direction;
          if (direction !== "up" && direction !== "down") return;
          const rows = WHEEL_LINES * (event.scroll?.delta ?? 1);
          scroller.scroll(direction === "up" ? -rows : rows);
        },
      },
      slide: (rows: number) => scroller.scroll(rows),
      /** True while a slide runs. */
      sliding: () => scroller.sliding,
      /** Stops a slide, and returns the rows it still had to go (negative is up). */
      stopSlide: () => scroller.stop(),
      slidePage: (direction: -1 | 1) => {
        const half = Math.floor((scrollRef.current?.viewport.height ?? 0) / 2);
        scroller.scroll(direction * Math.max(1, half));
      },
    }),
    [scroller, scrollRef],
  );
}
