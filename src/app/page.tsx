import fs from "fs";
import path from "path";
import { getDecks } from "@/lib/deck";
import { getAllProjects } from "@/lib/projects";
import { resolveTheme } from "@/lib/themes";
import HomeContent from "@/components/HomeContent";

export default function Home() {
  const featuredProjects = getAllProjects()
    .filter((p) => p.frontmatter.featured)
    .map((p) => {
      // the picture on the project's first slide
      const slide = path.join(process.cwd(), "public", "slides", `${p.slug}.webp`);
      return {
        ...p,
        theme: resolveTheme(p.slug, p.frontmatter.theme),
        slide: fs.existsSync(slide) ? `/slides/${p.slug}.webp` : null,
        decks: getDecks(p.slug, p.frontmatter),
      };
    });

  return <HomeContent featuredProjects={featuredProjects} />;
}
