"use client";

import { useLanguage } from "@/contexts/LanguageContext";
import ProjectCard from "@/components/ProjectCard";
import { Handwriting, InkFade, InkTrack } from "@/components/ink/Ink";
import type { ProjectFrontmatter } from "@/lib/projects";

interface ProjectsContentProps {
  projects: { slug: string; frontmatter: ProjectFrontmatter }[];
}

/** The project index: one pencil sketch per project, each opening into its own world. */
export default function ProjectsContent({ projects }: ProjectsContentProps) {
  const { t } = useLanguage();
  const title = t("projects.title");

  return (
    <div className="paper-page paper-page--wide">
      <InkTrack as="header" mode="view" start={1.3} span={0.6} className="paper-head">
        <h1 className="paper-head__title">
          <Handwriting key={title} text={title} from={0} to={0.6} />
        </h1>
        <InkFade as="p" className="paper-head__sub" from={0.5} to={0.9}>
          {t("projects.subtitle")}
        </InkFade>
      </InkTrack>

      {projects.length === 0 ? (
        <p className="paper-head__sub">{t("projects.empty")}</p>
      ) : (
        <div className="sketch-grid">
          {projects.map((project, i) => (
            <ProjectCard key={project.slug} slug={project.slug} frontmatter={project.frontmatter} index={i} />
          ))}
        </div>
      )}
    </div>
  );
}
