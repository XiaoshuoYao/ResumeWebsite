"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import UnityPlayer from "@/components/UnityPlayer";
import WebDemoPlayer from "@/components/WebDemoPlayer";
import type { Project } from "@/lib/projects";
import { playPoster, posterEmbeds } from "@/lib/videoPoster";

/** "用**图（Graph）**来": next to Chinese letters markdown does not always read the stars as stress */
const boldLeft = (html: string) =>
  html
    .split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\*\*([^*<>\n]+)\*\*/g, "<strong>$1</strong>")))
    .join("");

interface ProjectDetailContentProps {
  project: Project;
  zhContentHtml: string;
}

/**
 * A project as text, on paper. The projector on the home page is where a
 * project is shown (components/projector); this page is what a search engine,
 * a printer or a browser without WebGL gets of it, and it links back there.
 */
export default function ProjectDetailContent({ project, zhContentHtml }: ProjectDetailContentProps) {
  const { locale, t } = useLanguage();
  const { frontmatter, slug } = project;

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

  // A horizontal rule in the markdown starts a new section.
  // An embedded video is a poster until it is asked for (lib/videoPoster).
  const playLabel = t("project.playVideo");
  const sections = useMemo(
    () =>
      posterEmbeds(boldLeft(contentHtml), playLabel)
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

  return (
    <article className="project" data-locale={locale}>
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

          {(frontmatter.featured || frontmatter.github || frontmatter.demo || frontmatter.download) && (
            <div className="project-hero__links">
              {frontmatter.featured && <Link href={`/#${slug}`}>{t("show.watch")}</Link>}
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
        {frontmatter.webDemo && (
          <section className="project-section">
            <WebDemoPlayer
              demoPath={frontmatter.webDemo}
              poster={frontmatter.webDemoPoster}
              title={name}
            />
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
