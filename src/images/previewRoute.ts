/**
 * How an image preview may load for the Server a link came from (#512): through that
 * Server's proxy, as its IRC link goes, or not at all for an onion service. A Tor user
 * on an onion did not choose to load anything from the open web, as Halloy decides too.
 * Not at all either on a Server whose own config says "images": {"preview": "off"}
 * (#545), such as a bouncer that connects on to an onion, which honk can't see.
 *
 * Through a proxy, previews log in with a user name of their own, "honk-<id>-images",
 * so Tor (IsolateSOCKSAuth) gives them a circuit apart from the IRC link's "honk-<id>":
 * the image host sees another exit, and can't match the click to your IRC connection.
 * A user name written in the proxy URL is used as it is.
 *
 *   previewRoute("irc.libera.chat", "socks5h://127.0.0.1:9050", "libera")
 *     -> { kind: "on", proxy: { host: "127.0.0.1", port: 9050, resolve: "proxy", madeUpUser: "honk-libera-images" } }
 *   previewRoute("abc.onion", "socks5h://127.0.0.1:9050", "tor") -> { kind: "off", why: "Image previews are off on this server because it is a .onion address. ..." }
 *   previewRoute("irc.libera.chat", undefined, "libera")       -> { kind: "on" }
 *   previewRoute("bnc.example", undefined, "bnc", "off")       -> { kind: "off", why: "... its config says ..." }
 */

import type { ImagePreviewMode } from "../types.ts";
import { isOnion, type ProxyServer, socksProxy } from "../irc/protocol/socks5.ts";

export type PreviewRoute = { kind: "off"; why: string } | { kind: "on"; proxy?: ProxyServer };

/**
 * `host` and `serverId` are undefined when no Server is active, such as on the welcome
 * screen. `serverPreview` is the Server's own "images.preview": it can only turn previews
 * off. A top-level "off" never gets here: honk then has no previews at all.
 */
export function previewRoute(
  host: string | undefined,
  proxyUrl: string | undefined,
  serverId: string | undefined,
  serverPreview?: ImagePreviewMode,
): PreviewRoute {
  if (host !== undefined && isOnion(host)) {
    return { kind: "off", why: "Image previews are off on this server because it is a .onion address. A preview would download the image from a normal website, and that website would see when you opened it." };
  }
  if (serverPreview === "off") {
    return { kind: "off", why: 'Image previews are off on this server because its config says "images": {"preview": "off"}.' };
  }
  if (proxyUrl === undefined) return { kind: "on" };
  return { kind: "on", proxy: socksProxy(proxyUrl, serverId === undefined ? "images" : `${serverId}-images`) };
}
