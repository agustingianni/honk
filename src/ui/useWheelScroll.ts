import type { ScrollBoxRenderable } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useEffect, useRef, type RefObject } from "react";
import { type Frames, WheelScroll } from "./wheelScroll.ts";

/** Rows per turn of the mouse wheel. */
const WHEEL_LINES = 3;

/**
 * The scrollbox moves no rows for the wheel itself: WheelScroll moves them a few per
 * frame. The scrollbox still takes the wheel event, so the pane around it does not
 * scroll too.
 */
const NO_WHEEL_STEP = { tick: () => 0, reset: () => {} };

interface WheelScrollOptions {
  /**
   * Runs after each step, with the rows it tried to move, also when the view could not
   * move. False ends the scroll. The latest one passed is the one that runs.
   */
  afterStep?: (rows: number) => boolean;
  /** The renderer's frames by default; a test runs them by hand. */
  frames?: Frames;
  /** A change ends a scroll still sliding, such as a switch to another Buffer. */
  resetKey?: unknown;
}

/**
 * Makes the mouse wheel slide the scrollbox in `scrollRef` a few rows per frame (see
 * wheelScroll.ts). Spread `scrollboxProps` on the scrollbox:
 *
 *   const { wheel, scrollboxProps } = useWheelScroll(scrollRef);
 *   <scrollbox ref={scrollRef} {...scrollboxProps}>
 *
 * Call `wheel.stop()` before a jump that puts the view somewhere else.
 */
export function useWheelScroll(
  scrollRef: RefObject<ScrollBoxRenderable | null>,
  { afterStep, frames, resetKey }: WheelScrollOptions = {},
) {
  const renderer = useRenderer();
  const afterStepRef = useRef(afterStep);
  afterStepRef.current = afterStep;
  const wheelRef = useRef<WheelScroll | null>(null);
  wheelRef.current ??= new WheelScroll(
    (rows) => {
      const sb = scrollRef.current;
      if (!sb) return false;
      const before = sb.scrollTop;
      sb.scrollBy(rows);
      const moved = sb.scrollTop !== before;
      return (afterStepRef.current?.(rows) ?? true) && moved;
    },
    frames ?? {
      request: (fn) => renderer.requestAnimationFrame(fn),
      cancel: (handle) => renderer.cancelAnimationFrame(handle as number),
    },
  );
  const wheel = wheelRef.current;
  useEffect(() => () => wheel.stop(), [resetKey, wheel]);

  const scrollboxProps = {
    scrollAcceleration: NO_WHEEL_STEP,
    onMouseScroll: (event: { scroll?: { direction?: string; delta?: number } }) => {
      const direction = event.scroll?.direction;
      if (direction !== "up" && direction !== "down") return;
      const rows = WHEEL_LINES * (event.scroll?.delta ?? 1);
      wheel.scroll(direction === "up" ? -rows : rows);
    },
  };
  return { wheel, scrollboxProps };
}
