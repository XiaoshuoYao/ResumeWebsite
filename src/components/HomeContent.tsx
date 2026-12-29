"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import ProjectCard from "@/components/ProjectCard";
import ProjectorDesk from "@/components/projector/ProjectorDesk";
import type { DeskSlide } from "@/components/projector/scene";
import { Doodle, Handwriting, InkFade, InkText, InkTrack, RoughFrame } from "@/components/ink/Ink";
import { roughLine } from "@/components/ink/rough";
import type { DeckPair } from "@/lib/deckTypes";
import type { ProjectFrontmatter } from "@/lib/projects";
import type { Theme } from "@/lib/themes";

interface HomeContentProps {
  featuredProjects: {
    slug: string;
    frontmatter: ProjectFrontmatter;
    theme: Theme;
    /** the picture for its first slide, or null */
    slide: string | null;
    /** the whole project as slides, in both languages */
    decks: DeckPair;
  }[];
}

const UNDERLINE = [roughLine(480, 11, 2.6)];

/** a slide's own colour, on its mount */
const TINT: Partial<Record<Theme, string>> = {
  fairytale: "#ee6f8e",
  scifi: "#1f7bf2",
  comic: "#000000",
  blueprint: "#e0791b",
};

/** what fits on a mount: "Balloon — Physics-Based ..." -> "Balloon", "UE5 MCP Editor Plugin" -> "UE5 MCP" */
function labelOf(title: string) {
  const name = title.split(" — ")[0].trim();
  return name.length > 12 ? name.split(/\s+/).slice(0, 2).join(" ") : name;
}

/**
 * The home page is a blank sheet that writes itself: the name stroke by
 * stroke, then the desk it lies on develops, a slide projector with one slide
 * per featured project. A slide put into the projector is thrown onto the wall
 * and the project is shown there, slide by slide. Where the projector cannot
 * be drawn, the projects are cards below that lead to their text.
 */
export default function HomeContent({ featuredProjects }: HomeContentProps) {
  const { t, locale } = useLanguage();

  const slides = useMemo<DeskSlide[]>(
    () =>
      featuredProjects.map(({ slug, frontmatter: fm, theme, slide }, i) => ({
        slug,
        href: `/#${slug}`,
        theme,
        index: String(i + 1).padStart(2, "0"),
        label: labelOf(fm.title),
        title: locale === "zh" && fm.title_zh ? fm.title_zh : fm.title,
        image: slide,
        tint: fm.tint ?? TINT[theme] ?? "#1c1c20",
      })),
    [featuredProjects, locale]
  );

  const lang = locale === "zh" ? "zh" : "en";
  const decks = useMemo(() => featuredProjects.map((p) => p.decks[lang]), [featuredProjects, lang]);

  return (
    <div className="home">

      {/* ---- the blank sheet, and the desk under it ---- */}
      <InkTrack mode="auto" as="section" className="home-hero">
        <div className="home-hero__stage">
          <div className="home-hero__text">
            <h1 className="home-hero__name">
              <Handwriting className="home-hero__hanzi" text="姚晓硕" from={0.03} to={0.3} />
              <Handwriting className="home-hero__latin" text="Xiaoshuo Yao" from={0.3} to={0.44} />
            </h1>
            <Doodle
              className="home-hero__rule"
              viewBox="0 0 480 8"
              preserveAspectRatio="none"
              paths={UNDERLINE}
              from={0.44}
              to={0.48}
              strokeWidth={1.8}
            />
            <div className="home-hero__links">
              <Link href="/resume" className="pen-link">
                <RoughFrame from={0.5} to={0.55} seed={5} />
                <InkText text={t("home.viewResume")} from={0.51} to={0.56} />
              </Link>
              <Link href="/projects" className="pen-link">
                <RoughFrame from={0.55} to={0.6} seed={9} />
                <InkText text={t("home.seeProjects")} from={0.56} to={0.61} />
              </Link>
            </div>
          </div>

          {slides.length > 0 && (
            <ProjectorDesk
              slides={slides}
              decks={decks}
              words={{
                hint: t("home.projectorHint"),
                hintTouch: t("home.projectorHintTouch"),
                hintDrop: t("home.projectorDrop"),
                push: t("home.projectorPush"),
                keyHint: t("home.projectorKeys"),
                tryIt: t("show.tryIt"),
                label: t("show.label"),
                prev: t("show.prev"),
                next: t("show.next"),
                close: t("show.close"),
                how: t("show.how"),
                howTouch: t("show.howTouch"),
                stop: t("show.stop"),
                fullscreen: t("show.fullscreen"),
                play: t("show.play"),
                github: t("project.githubRepo"),
                demo: t("project.liveDemo"),
                download: t("project.download"),
              }}
            />
          )}
        </div>
      </InkTrack>

      {/* ---- featured projects, as cards: only where the projector cannot be drawn ---- */}
      {featuredProjects.length > 0 && (
        <section className="home-section home-featured">
          <InkTrack mode="view" start={0.88} span={0.4} className="home-section__head">
            <h2>
              <Handwriting className="home-section__title" text={t("home.featuredProjects")} from={0} to={0.62} />
            </h2>
            <InkText className="home-section__note" text={t("home.projectsNote")} from={0.6} to={1} />
          </InkTrack>
          <div className="sketch-grid">
            {featuredProjects.map((project, i) => (
              <ProjectCard key={project.slug} slug={project.slug} frontmatter={project.frontmatter} index={i} plain />
            ))}
          </div>
        </section>
      )}

      {/* ---- sign-off ---- */}
      <InkTrack mode="view" start={0.92} span={0.36} as="section" className="home-section home-contact">
        <h2>
          <Handwriting className="home-contact__title" text={t("home.contact")} from={0} to={0.55} />
        </h2>
        <InkFade className="home-contact__links" from={0.55} to={1}>
          <a href="mailto:yaoxiaos@usc.edu">yaoxiaos@usc.edu</a>
          <a href="https://github.com/XiaoshuoYao" target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          <Link href="/resume">{t("nav.resume")}</Link>
        </InkFade>
      </InkTrack>
    </div>
  );
}
