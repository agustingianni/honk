// PROTOTYPE: a shimmer, a bright band that slides once across a text, left to right.
//
//   frame 1:  [Mes]sage or /help...
//   frame 2:  Me[ssa]ge or /help...
//
// useShimmer(key, length) runs one sweep each time `key` changes to a new non-null
// value, then stops: no timer runs while nothing moves.

import { useEffect, useState } from "react";
import { mix } from "../themes/scheme.ts";

/** How many cells on each side of the center still get some of the light. */
const BAND = 3;

/**
 * The center of the band, in cells, while a sweep runs; null when still.
 * `stepMs` is the time the band takes to move one cell.
 */
export function useShimmer(key: string | null, length: number, stepMs = 30): number | null {
  const [center, setCenter] = useState<number | null>(null);
  useEffect(() => {
    if (key === null) {
      setCenter(null);
      return;
    }
    let at = -BAND;
    setCenter(at);
    const id = setInterval(() => {
      at += 1;
      if (at > length + BAND) {
        clearInterval(id);
        setCenter(null);
      } else setCenter(at);
    }, stepMs);
    return () => clearInterval(id);
    // A new key starts a new sweep; the length is read at its start.
  }, [key]);
  return center;
}

/** The color of cell `i`: `base`, brighter toward `light` the nearer it is to the center. */
export function shimmerColor(i: number, center: number | null, base: string, light: string): string {
  if (center === null) return base;
  const distance = Math.abs(i - center);
  if (distance > BAND) return base;
  // 1 at the center, falling off smoothly to 0 past the band.
  const weight = Math.cos(((distance / (BAND + 1)) * Math.PI) / 2);
  return mix(base, light, weight);
}
