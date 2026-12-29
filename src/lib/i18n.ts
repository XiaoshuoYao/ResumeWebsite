export type Locale = "en" | "zh";

const translations = {
  en: {
    nav: {
      home: "Home",
      resume: "Resume",
      projects: "Projects",
    },
    home: {
      greeting: "",
      viewResume: "View Resume",
      seeProjects: "See Projects",
      featuredProjects: "Featured Projects",
      hint: "scroll down — pen meets paper",
      projectsNote: "one slide at a time",
      projectorHint: "drag a slide into the projector",
      projectorHintTouch: "hold a slide, then drag it into the projector",
      projectorDrop: "over the slot",
      projectorPush: "push it down",
      projectorKeys: "Press Enter to load it into the projector",
      contact: "Get in touch",
      open: "open →",
    },
    projects: {
      title: "Projects",
      subtitle: "A collection of things I've built.",
      empty: "No projects yet. Add markdown files to content/projects/ to get started.",
    },
    show: {
      label: "Slide show",
      prev: "Previous slide",
      next: "Next slide",
      close: "Take the slide out",
      how: "scroll, click or press → for the next slide",
      howTouch: "swipe up for the next slide",
      stop: "Back to the slide",
      fullscreen: "Full screen",
      play: "Play",
      tryIt: "Click to play",
      watch: "Watch it as slides",
    },
    project: {
      backToProjects: "\u2190 Back to Projects",
      githubRepo: "GitHub Repo",
      liveDemo: "Live Demo",
      download: "Download",
      playVideo: "Play video",
      launchDemo: "Launch Interactive WebGL Prototype",
      stopDemo: "Close Demo",
      fullscreen: "Fullscreen",
      demoLoading: "Initializing 3D voxel & structural solver…",
    },
    footer: {
      rights: "All rights reserved.",
    },
  },
  zh: {
    nav: {
      home: "\u9996\u9875",
      resume: "\u7b80\u5386",
      projects: "\u9879\u76ee",
    },
    home: {
      greeting: "",
      viewResume: "\u67e5\u770b\u7b80\u5386",
      seeProjects: "\u67e5\u770b\u9879\u76ee",
      featuredProjects: "\u7cbe\u9009\u9879\u76ee",
      hint: "\u5411\u4e0b\u6eda\u52a8\uff0c\u843d\u7b14",
      projectsNote: "一张一张，慢慢看",
      projectorHint: "\u628a\u5e7b\u706f\u7247\u62d6\u8fdb\u5e7b\u706f\u673a",
      projectorHintTouch: "按住幻灯片，拖进幻灯机",
      projectorDrop: "对准插槽",
      projectorPush: "往下推",
      projectorKeys: "\u6309\u56de\u8f66\u628a\u5b83\u88c5\u8fdb\u5e7b\u706f\u673a",
      contact: "\u8054\u7cfb\u6211",
      open: "\u7ffb\u5f00 \u2192",
    },
    projects: {
      title: "\u9879\u76ee",
      subtitle: "\u6211\u6784\u5efa\u7684\u4e00\u4e9b\u4f5c\u54c1\u3002",
      empty: "\u6682\u65e0\u9879\u76ee\u3002\u5728 content/projects/ \u76ee\u5f55\u4e0b\u6dfb\u52a0 Markdown \u6587\u4ef6\u5373\u53ef\u5f00\u59cb\u3002",
    },
    show: {
      label: "幻灯放映",
      prev: "上一张",
      next: "下一张",
      close: "取出幻灯片",
      how: "滚轮、点击或按 → 看下一张",
      howTouch: "往上推，看下一张",
      stop: "回到幻灯片",
      fullscreen: "全屏",
      play: "播放",
      tryIt: "点击试玩",
      watch: "在幻灯机里放映",
    },
    project: {
      backToProjects: "\u2190 \u8fd4\u56de\u9879\u76ee\u5217\u8868",
      githubRepo: "GitHub \u4ed3\u5e93",
      liveDemo: "\u5728\u7ebf\u6f14\u793a",
      download: "\u4e0b\u8f7d",
      playVideo: "\u64ad\u653e\u89c6\u9891",
      launchDemo: "\u70b9\u51fb\u5728\u6d4f\u89c8\u5668\u4e2d\u76f4\u63a5\u8bd5\u73a9 WebGL \u539f\u578b",
      stopDemo: "\u6536\u8d77\u8bd5\u73a9",
      fullscreen: "\u5168\u5c4f",
      demoLoading: "\u6b63\u5728\u521d\u59cb\u5316\u4f53\u7d20\u4e0e\u4e09\u7ef4\u53d7\u529b\u6c42\u89e3\u5668\u2026",
    },
    footer: {
      rights: "\u4fdd\u7559\u6240\u6709\u6743\u5229\u3002",
    },
  },
} as const;

export function t(locale: Locale, path: string): string {
  const keys = path.split(".");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let value: any = translations[locale];
  for (const key of keys) {
    value = value?.[key];
  }
  return (value as string) ?? path;
}
