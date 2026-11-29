import type { BufferBadge } from "./display.ts";

/**
 * A buffer's badge, inside a <text>. A filled one is drawn as a pill: the panel's own
 * color (`surface`) on the badge color. OpenTUI's inverse attribute draws red on red
 * here, so the colors are set by hand.
 */
export function BadgeText({ badge, surface }: { badge: BufferBadge; surface: string }) {
  return (
    <span fg={badge.filled ? surface : badge.color} bg={badge.filled ? badge.color : undefined}>
      <strong>{badge.text}</strong>
    </span>
  );
}
