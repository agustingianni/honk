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

/** The rows PageUp and PageDown move: half the visible rows, at least one. */
export function halfPage(sb: ScrollBoxRenderable | null): number {
  return Math.max(1, Math.floor((sb?.viewport.height ?? 0) / 2));
}

/**
 * Slides the scrollbox in `scrollRef` a few rows per frame (see smoothScroll.ts).
 * `scrollboxProps` make the mouse wheel slide it, and `slide(rows)` slides it for a
 * key (negative is up):
 *
 *   const { scrollboxProps, slide } = useSmoothScroll(scrollRef);
 *   <scrollbox ref={scrollRef} {...scrollboxProps}>
 *   slide(-3);   // Shift+Up
 *
 * `frames` runs the steps: the renderer's frames by default, and a queue a test runs by
 * hand (manualFrames).
 */
export function useSmoothScroll(scrollRef: RefObject<ScrollBoxRenderable | null>, frames?: Frames) {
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
    }),
    [scroller],
  );
}
