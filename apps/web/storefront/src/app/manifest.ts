import type { MetadataRoute } from "next";

/** Lets phones add Auray to the home screen with the brand name, colours and icons. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Auray",
    short_name: "Auray",
    description: "Contemporary clothing designed to be worn for years.",
    start_url: "/",
    display: "browser",
    background_color: "#ffffe3",
    theme_color: "#ffffe3",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
