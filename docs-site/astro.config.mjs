// The docs site, published under https://agustingianni.github.io/honk/docs/ next to the
// landing page in site/. The pages workflow builds it and copies dist/ to site/docs/.
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

export default defineConfig({
  site: "https://agustingianni.github.io",
  base: "/honk/docs",
  // Keep quotes straight: a reader copies "tls": false out of a sentence too.
  markdown: { smartypants: false },
  // No telemetry, no font or image service: the pages are plain HTML and CSS.
  integrations: [
    starlight({
      title: "honk",
      description: "An IRC client for your terminal, built around the keyboard.",
      favicon: "/favicon.svg",
      customCss: ["./src/styles/honk.css"],
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/agustingianni/honk" }],
      editLink: { baseUrl: "https://github.com/agustingianni/honk/edit/main/docs-site/" },
      lastUpdated: false,
      sidebar: [
        { label: "Home", link: "/" },
        {
          label: "Start here",
          items: ["start/install", "start/connect", "start/docker"],
        },
        {
          label: "Using honk",
          items: [
            "using/keys",
            "using/commands",
            "using/pins",
            "using/channel-list",
            "using/mouse",
            "using/log",
            "using/image-previews",
            "using/dcc",
            "using/irc-links",
          ],
        },
        {
          label: "Configuration",
          items: [
            "config/settings",
            "config/config-file",
            "config/nicks-and-login",
            "config/tls",
            "config/notifications",
            "config/appearance",
            "config/chat",
            "config/privacy",
          ],
        },
        { label: "Guides", items: ["guides/proxy-and-tor", "guides/over-ssh"] },
        { label: "Reference", items: ["reference/command-line", "reference/limits"] },
        { label: "Landing page", link: "https://agustingianni.github.io/honk/", attrs: { target: "_self" } },
      ],
    }),
  ],
});
