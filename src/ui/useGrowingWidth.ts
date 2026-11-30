import { useEffect, useState } from "react";

/** The widest width seen for a key, such as a buffer. */
export interface WidthSeen {
  key: string;
  width: number;
}

/**
 * Where a component keeps its widest width when it unmounts, so it gets the same
 * width when it mounts again.
 */
export interface WidthMemory {
  current: WidthSeen | null;
}

/**
 * `fitted`, or the widest `fitted` seen while the same `key` (a buffer) is on
 * screen, so a column does not get narrower when a long name leaves and the
 * text next to it does not move. A new key starts over. The width kept is at
 * most `max`, in case `max` gets smaller. With `memory`, the width also survives
 * an unmount. The key must also change when the way of measuring does, such
 * as with the theme version, or a width measured the old way stays.
 *
 *   useGrowingWidth("net:#a", 12) -> 12
 *   useGrowingWidth("net:#a", 20) -> 20   a long nick joins
 *   useGrowingWidth("net:#a", 12) -> 20   it leaves
 *   useGrowingWidth("net:#b", 12) -> 12   another buffer
 */
export function useGrowingWidth(key: string, fitted: number, max = Infinity, memory?: WidthMemory): number {
  // State set during render, as React suggests for a value that depends on earlier renders.
  const [seen, setSeen] = useState<WidthSeen>(() => memory?.current ?? { key, width: fitted });
  const width = seen.key === key ? Math.max(Math.min(seen.width, max), fitted) : fitted;
  if (seen.key !== key || seen.width !== width) setSeen({ key, width });
  useEffect(() => {
    if (memory) memory.current = seen;
  }, [memory, seen]);
  return width;
}
