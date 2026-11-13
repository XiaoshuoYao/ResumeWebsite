import {
  Caveat,
  Newsreader,
  Long_Cang,
  Fraunces,
  Roboto,
  Syncopate,
  Barlow,
  JetBrains_Mono,
  ZCOOL_QingKe_HuangYou,
  Special_Elite,
  ZCOOL_XiaoWei,
} from "next/font/google";

// Paper (home / resume / project list)
const hand = Caveat({ subsets: ["latin"], variable: "--font-hand", display: "swap" });
const serif = Newsreader({
  subsets: ["latin"],
  variable: "--font-serif",
  display: "swap",
  style: ["normal", "italic"],
  // next has no fallback metrics for Newsreader; skip them instead of warning on every build
  adjustFontFallback: false,
});
const handCjk = Long_Cang({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-hand-cjk",
  display: "swap",
  preload: false,
});

// Fairytale (Balloon)
const story = Fraunces({
  subsets: ["latin"],
  variable: "--font-story",
  display: "swap",
  style: ["normal", "italic"],
  axes: ["SOFT", "opsz"],
  preload: false,
});

// BLUE: a wide geometric display face and a plain technical one
const film = Syncopate({ weight: ["400", "700"], subsets: ["latin"], variable: "--font-film", display: "swap", preload: false });
const filmBody = Barlow({
  weight: ["300", "400", "500", "600"],
  subsets: ["latin"],
  variable: "--font-film-body",
  display: "swap",
  preload: false,
});

// MCP plugin: the face the Unreal Editor sets its own interface in
const ue = Roboto({
  weight: ["400", "500", "700"],
  subsets: ["latin"],
  variable: "--font-ue",
  display: "swap",
  preload: false,
});
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-code", display: "swap", preload: false });
const techCjk = ZCOOL_QingKe_HuangYou({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-tech-cjk",
  display: "swap",
  preload: false,
});

// Comic (Unwaking)
const typewriter = Special_Elite({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-typewriter",
  display: "swap",
  preload: false,
});
const comicCjk = ZCOOL_XiaoWei({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-comic-cjk",
  display: "swap",
  preload: false,
});

export const fontVariables = [
  hand,
  serif,
  handCjk,
  story,
  film,
  filmBody,
  ue,
  mono,
  techCjk,
  typewriter,
  comicCjk,
]
  .map((f) => f.variable)
  .join(" ");
