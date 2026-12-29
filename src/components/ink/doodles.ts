import type { Theme } from "@/lib/themes";

/** Little pencil sketches, one per project world. Each string is one pen stroke. */
export const DOODLES: Record<Theme, { viewBox: string; paths: string[] }> = {
  // a balloon on a string, and a cloud
  fairytale: {
    viewBox: "0 0 100 100",
    paths: [
      "M52 8C33 7 20 21 21 39C22 55 37 66 51 69C65 66 81 55 82 38C83 21 70 8 52 8",
      "M37 22C32 27 30 33 31 40",
      "M47 69L44 76L57 76L54 69",
      "M51 76C45 81 58 85 51 90C47 93 53 96 50 99",
      "M4 86C0 86 0 80 4 79C5 74 13 74 14 79C19 78 20 86 15 86Z",
      "M80 80C77 80 77 75 80 75C81 71 87 71 88 75C92 74 93 80 89 80Z",
    ],
  },
  // a modular ship: hull blocks, wings, thrust
  scifi: {
    viewBox: "0 0 100 100",
    paths: [
      "M22 62L54 62L74 50L54 38L22 38Z",
      "M33 38L33 62",
      "M44 38L44 62",
      "M56 44L65 50L56 56",
      "M30 38L22 22L38 22L44 38",
      "M30 62L22 78L38 78L44 62",
      "M17 44L7 44",
      "M17 50L2 50",
      "M17 56L7 56",
      "M84 18L84 26M80 22L88 22",
      "M90 72L90 77M87.5 74.5L92.5 74.5",
    ],
  },
  // a manga page: four panels, a closed eye, a speech bubble
  comic: {
    viewBox: "0 0 100 100",
    paths: [
      "M9 10L57 8L56 50L10 52Z",
      "M63 8L92 10L91 38L62 38Z",
      "M62 44L91 44L90 90L61 92Z",
      "M10 58L55 56L55 92L9 90Z",
      "M20 32C27 25 39 25 46 32",
      "M24 34L22 38M33 36L33 40M42 34L44 38",
      "M70 17L80 17L70 28L81 28",
      "M19 70C19 63 46 62 46 71C46 78 35 80 30 79L23 86L25 78C20 77 19 74 19 70",
      "M68 56L84 56M68 63L84 63M68 70L78 70",
    ],
  },
  // blueprint nodes with pins and wires
  blueprint: {
    viewBox: "0 0 100 100",
    paths: [
      "M8 30L38 30Q41 30 41 33L41 60Q41 63 38 63L8 63Q5 63 5 60L5 33Q5 30 8 30",
      "M5 39L41 39",
      "M62 8L92 8Q95 8 95 11L95 32Q95 35 92 35L62 35Q59 35 59 32L59 11Q59 8 62 8",
      "M59 17L95 17",
      "M62 58L92 58Q95 58 95 61L95 88Q95 91 92 91L62 91Q59 91 59 88L59 61Q59 58 62 58",
      "M59 67L95 67",
      "M41 47C52 47 48 26 59 26",
      "M41 55C52 55 48 78 59 78",
      "M66 84L78 84",
    ],
  },
  // a sheet of paper with a few written lines
  paper: {
    viewBox: "0 0 100 100",
    paths: [
      "M22 8L66 8L80 22L80 92L22 92Z",
      "M66 8L66 22L80 22",
      "M32 36L70 36",
      "M32 48L70 48",
      "M32 60L70 60",
      "M32 72L56 72",
    ],
  },
};

/** Project-specific pencil sketches for paper-themed projects */
export const SLUG_DOODLES: Record<string, { viewBox: string; paths: string[] }> = {
  // a multi-storey building tilting mid-collapse, with a blast spark at a base column
  "demolition-daily": {
    viewBox: "0 0 100 100",
    paths: [
      "M8 88L92 88",
      "M20 88L20 52L50 52L50 88",
      "M24 20L66 28L60 54L18 46Z",
      "M29 62L36 62L36 72L29 72Z",
      "M30 30L37 31.5L35.5 39L28.5 37.5Z",
      "M47 33.5L54 35L52.5 42.5L45.5 41Z",
      "M50 74L58 68L68 74L60 80Z",
      "M52 72L52 60M46 66L58 66M47 61L57 71M57 61L47 71",
      "M74 62L83 65L80 73",
    ],
  },
  // a pitched tiled cottage roof and earthen wall brushed by wind currents
  aeolian: {
    viewBox: "0 0 100 100",
    paths: [
      "M14 50L52 24L88 50",
      "M22 45L52 29L80 45",
      "M25 49L25 84L77 84L77 49",
      "M45 84L45 63L58 63L58 84",
      "M65 58C62 63 66 67 63 73",
      "M8 32L32 32C37 32 37 25 32 25",
      "M6 41L22 41",
      "M72 20L93 20C97 20 97 14 92 14",
      "M12 84L88 84",
    ],
  },
};
