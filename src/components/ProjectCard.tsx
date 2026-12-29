"use client";

import Link from "next/link";
import type { ProjectFrontmatter } from "@/lib/projects";
import { resolveTheme } from "@/lib/themes";
import { useLanguage } from "@/contexts/LanguageContext";
import { Doodle, InkFade, InkText, InkTrack, RoughFrame } from "@/components/ink/Ink";
import { DOODLES, SLUG_DOODLES } from "@/components/ink/doodles";

interface ProjectCardProps {
  slug: string;
  frontmatter: ProjectFrontmatter;
  index?: number;
  /** leads to the project's text; else a featured one is shown in the home page's projector */
  plain?: boolean;
}

/** A project as a pencil sketch: the frame, a doodle and the words are drawn as the card scrolls in. */
export default function ProjectCard({ slug, frontmatter, index = 0, plain = false }: ProjectCardProps) {
  const { locale, t } = useLanguage();
  const theme = resolveTheme(slug, frontmatter.theme);
  const doodle = SLUG_DOODLES[slug] ?? DOODLES[theme];
  const title =
    locale === "zh" && frontmatter.title_zh ? frontmatter.title_zh : frontmatter.title;
  const description =
    locale === "zh" && frontmatter.description_zh
      ? frontmatter.description_zh
      : frontmatter.description;

  return (
    <InkTrack mode="view" start={0.9} span={0.46}>
      <Link href={frontmatter.featured && !plain ? `/#${slug}` : `/projects/${slug}`} className="sketch-card" data-tint={theme}>
        <RoughFrame from={0} to={0.42} seed={index * 7 + 3} />
        <Doodle
          className="sketch-card__doodle"
          viewBox={doodle.viewBox}
          paths={doodle.paths}
          from={0.12}
          to={0.8}
          strokeWidth={2}
        />
        <div className="min-w-0 flex-1">
          <InkText as="h3" className="sketch-card__title" text={title} from={0.2} to={0.55} />
          <InkFade as="p" className="sketch-card__desc" from={0.5} to={0.85}>
            {description}
          </InkFade>
          <InkFade className="sketch-card__tags" from={0.72} to={1}>
            {frontmatter.tech.map((tech) => (
              <span key={tech}>{tech}</span>
            ))}
          </InkFade>
        </div>
        <span className="sketch-card__go" aria-hidden="true">
          {t("home.open")}
        </span>
      </Link>
    </InkTrack>
  );
}
