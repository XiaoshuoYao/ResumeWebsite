"use client";

import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import ProjectCard from "@/components/ProjectCard";
import { Doodle, Handwriting, InkFade, InkText, InkTrack, RoughFrame } from "@/components/ink/Ink";
import { roughLine } from "@/components/ink/rough";
import type { ProjectFrontmatter } from "@/lib/projects";

interface HomeContentProps {
  featuredProjects: { slug: string; frontmatter: ProjectFrontmatter }[];
}

const UNDERLINE = [roughLine(480, 11, 2.6)];

/**
 * The home page is a blank sheet. Scrolling writes on it: the name stroke by
 * stroke while the first screen stays pinned, then everything else as it
 * comes into view.
 */
export default function HomeContent({ featuredProjects }: HomeContentProps) {
  const { t } = useLanguage();

  return (
    <div className="home">

      {/* ---- the blank sheet ---- */}
      <InkTrack mode="pin" as="section" className="home-hero">
        <div className="home-hero__stage">
          <h1 className="flex flex-col items-center">
            <Handwriting className="home-hero__hanzi" text="姚晓硕" from={0.03} to={0.4} />
            <Handwriting className="home-hero__latin" text="Xiaoshuo Yao" from={0.41} to={0.62} />
          </h1>
          <Doodle
            className="home-hero__rule"
            viewBox="0 0 480 8"
            preserveAspectRatio="none"
            paths={UNDERLINE}
            from={0.63}
            to={0.69}
            strokeWidth={1.8}
          />
          <InkText as="p" className="home-hero__tagline" text={t("home.tagline")} from={0.7} to={0.84} />
          <div className="home-hero__links">
            <Link href="/resume" className="pen-link">
              <RoughFrame from={0.85} to={0.91} seed={5} />
              <InkText text={t("home.viewResume")} from={0.86} to={0.92} />
            </Link>
            <Link href="/projects" className="pen-link">
              <RoughFrame from={0.91} to={0.97} seed={9} />
              <InkText text={t("home.seeProjects")} from={0.92} to={0.98} />
            </Link>
          </div>

          <InkFade out className="home-hero__hint" from={0} to={0.04}>
            <span>{t("home.hint")}</span>
            <svg viewBox="0 0 14 22" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 1.5C6.4 7 7.6 12 7 19.5M2 14.5L7 20L12 14.5" />
            </svg>
          </InkFade>
        </div>
      </InkTrack>

      {/* ---- featured projects ---- */}
      {featuredProjects.length > 0 && (
        <section className="home-section">
          <InkTrack mode="view" start={0.88} span={0.4} className="home-section__head">
            <h2>
              <Handwriting className="home-section__title" text={t("home.featuredProjects")} from={0} to={0.62} />
            </h2>
            <InkText className="home-section__note" text={t("home.projectsNote")} from={0.6} to={1} />
          </InkTrack>
          <div className="sketch-grid">
            {featuredProjects.map((project, i) => (
              <ProjectCard key={project.slug} slug={project.slug} frontmatter={project.frontmatter} index={i} />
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
