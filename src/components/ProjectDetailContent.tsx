"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, type ComponentType } from "react";
import { clearSceneReady, markSceneReady } from "@/components/scenes/stage";
import { useLanguage } from "@/contexts/LanguageContext";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import UnityPlayer from "@/components/UnityPlayer";
import type { Project } from "@/lib/projects";
import { resolveTheme, type Theme } from "@/lib/themes";
import { playPoster, posterEmbeds } from "@/lib/videoPoster";

// Each project world has its own three.js scene, loaded only on its page.
const SCENES: Partial<Record<Theme, ComponentType>> = {
  comic: dynamic(() => import("@/components/scenes/ComicScene"), { ssr: false }),
  fairytale: dynamic(() => import("@/components/scenes/BalloonScene"), { ssr: false }),
  scifi: dynamic(() => import("@/components/scenes/BlueScene"), { ssr: false }),
  blueprint: dynamic(() => import("@/components/scenes/EditorScene"), { ssr: false }),
};

interface ProjectDetailContentProps {
  project: Project;
  zhContentHtml: string;
}

export default function ProjectDetailContent({ project, zhContentHtml }: ProjectDetailContentProps) {
  const { locale, t } = useLanguage();
  const { frontmatter, slug } = project;
  const theme = resolveTheme(slug, frontmatter.theme);
  const Scene = SCENES[theme];

  const title =
    locale === "zh" && frontmatter.title_zh ? frontmatter.title_zh : frontmatter.title;
  const description =
    locale === "zh" && frontmatter.description_zh
      ? frontmatter.description_zh
      : frontmatter.description;
  const contentHtml = locale === "zh" ? zhContentHtml : project.contentHtml;

  // "Name — what it is" becomes a big name and a subtitle
  const [name, ...rest] = title.split(/\s+[—–-]\s+/);
  const subtitle = rest.join(" — ");

  // A horizontal rule in the markdown starts a new section; themes turn
  // sections into comic panels, HUD panels, storybook pages, graph nodes…
  // An embedded video is a poster until it is asked for (lib/videoPoster).
  const playLabel = t("project.playVideo");
  const sections = useMemo(
    () =>
      posterEmbeds(contentHtml, playLabel)
        .split(/<hr\s*\/?>/i)
        .map((s) => s.trim())
        .filter(Boolean),
    [contentHtml, playLabel]
  );

  // A plain click on a poster plays the video in place; with a modifier key the
  // link is left alone and opens the video on YouTube, as links do.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const poster = (e.target as Element | null)?.closest?.<HTMLElement>("a.video-poster");
      if (poster && playPoster(poster)) e.preventDefault();
    };
    body.addEventListener("click", onClick);
    return () => body.removeEventListener("click", onClick);
  }, []);

  const year = new Date(frontmatter.date).getFullYear();

  // a project without a scene has nothing to wait for: tell the page transition so
  useEffect(() => {
    if (Scene) return;
    markSceneReady();
    return clearSceneReady;
  }, [Scene]);

  return (
    <article className="project" data-locale={locale}>
      {Scene && <Scene />}

      <header className="project-hero">
        <div className="project-hero__inner">
          <Link href="/projects" className="project-hero__back">
            {t("project.backToProjects")}
          </Link>

          <p className="project-hero__kicker">
            <span>{frontmatter.tech[0]}</span>
            {!Number.isNaN(year) && <span>{year}</span>}
          </p>

          <h1 className="project-hero__title">
            <span className="project-hero__name" data-text={name}>
              {name}
            </span>
            {subtitle && <span className="project-hero__sub">{subtitle}</span>}
          </h1>

          <p className="project-hero__desc">{description}</p>

          <ul className="project-hero__tech">
            {frontmatter.tech.map((tech) => (
              <li key={tech}>{tech}</li>
            ))}
          </ul>

          {(frontmatter.github || frontmatter.demo || frontmatter.download) && (
            <div className="project-hero__links">
              {frontmatter.github && (
                <a href={frontmatter.github} target="_blank" rel="noopener noreferrer">
                  {t("project.githubRepo")}
                </a>
              )}
              {frontmatter.demo && (
                <a href={frontmatter.demo} target="_blank" rel="noopener noreferrer">
                  {t("project.liveDemo")}
                </a>
              )}
              {frontmatter.download && (
                <a href={frontmatter.download} target="_blank" rel="noopener noreferrer">
                  {t("project.download")}
                </a>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="project-body" ref={bodyRef}>
        {frontmatter.type === "unity" && frontmatter.unityBuild && (
          <section className="project-section">
            <UnityPlayer buildPath={frontmatter.unityBuild} title={name} />
          </section>
        )}
        {sections.map((html, i) => (
          <section key={i} className="project-section">
            <MarkdownRenderer contentHtml={html} />
          </section>
        ))}

        <nav className="project-end">
          <Link href="/projects">{t("project.backToProjects")}</Link>
        </nav>
      </div>
    </article>
  );
}
