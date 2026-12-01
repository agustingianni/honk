import type { ScrollBoxRenderable } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useMemo, useRef, type RefObject } from "react";
import { type Frames, WheelScroll } from "./wheelScroll.ts";

/** Rows per turn of the mouse wheel. */
const WHEEL_LINES = 3;

/**
 * The scrollbox moves no rows for the wheel itself: WheelScroll moves them a few per
 * frame. The scrollbox still takes the wheel event, so the pane around it does not
 * scroll too.
 */
const NO_WHEEL_STEP = { tick: () => 0, reset: () => {} };

/**
 * Props that make the mouse wheel slide the scrollbox in `scrollRef` a few rows per
 * frame (see wheelScroll.ts):
 *
 *   const wheelProps = useWheelScroll(scrollRef);
 *   <scrollbox ref={scrollRef} {...wheelProps}>
 *
 * `frames` runs the steps: the renderer's frames by default, and a queue a test runs by
 * hand (manualFrames).
 */
export function useWheelScroll(scrollRef: RefObject<ScrollBoxRenderable | null>, frames?: Frames) {
  const renderer = useRenderer();
  const wheelRef = useRef<WheelScroll | null>(null);
  wheelRef.current ??= new WheelScroll(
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
  const wheel = wheelRef.current;
  return useMemo(
    () => ({
      scrollAcceleration: NO_WHEEL_STEP,
      onMouseScroll: (event: { scroll?: { direction?: string; delta?: number } }) => {
        const direction = event.scroll?.direction;
        if (direction !== "up" && direction !== "down") return;
        const rows = WHEEL_LINES * (event.scroll?.delta ?? 1);
        wheel.scroll(direction === "up" ? -rows : rows);
      },
    }),
    [wheel],
  );
}
