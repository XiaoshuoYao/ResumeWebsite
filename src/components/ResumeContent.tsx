"use client";

import { useEffect, useRef } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import { Handwriting, InkFade, InkTrack } from "@/components/ink/Ink";

interface ResumeData {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  frontmatter: Record<string, any>;
  contentHtml: string;
}

interface ResumeContentProps {
  en: ResumeData;
  zh: ResumeData;
}

/** The résumé on the same sheet of paper as the home page: the name is written, section rules are pencilled in as you reach them. */
export default function ResumeContent({ en, zh }: ResumeContentProps) {
  const { locale } = useLanguage();
  const { frontmatter, contentHtml } = locale === "zh" ? zh : en;
  const bodyRef = useRef<HTMLDivElement>(null);

  // underline each section heading as it scrolls into view
  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !("IntersectionObserver" in window)) return;
    root.classList.add("will-ink");
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add("is-inked");
            io.unobserve(e.target);
          }
        });
      },
      { rootMargin: "0px 0px -12% 0px", threshold: 0.6 }
    );
    root.querySelectorAll("h2").forEach((h) => io.observe(h));
    return () => io.disconnect();
  }, [contentHtml]);

  return (
    <div className="paper-page">
      <InkTrack as="header" mode="view" start={1.3} span={0.6} className="paper-head">
        <h1 className="paper-head__title">
          <Handwriting key={frontmatter.name} text={String(frontmatter.name ?? "")} from={0} to={0.62} />
        </h1>
        <InkFade as="p" className="paper-head__sub" from={0.55} to={0.82}>
          {frontmatter.title}
        </InkFade>
        <InkFade className="paper-head__links" from={0.74} to={1}>
          {frontmatter.email && <a href={`mailto:${frontmatter.email}`}>{frontmatter.email}</a>}
          {frontmatter.github && (
            <a href={frontmatter.github} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
          )}
          {frontmatter.linkedin && (
            <a href={frontmatter.linkedin} target="_blank" rel="noopener noreferrer">
              LinkedIn
            </a>
          )}
        </InkFade>
      </InkTrack>
      <div ref={bodyRef}>
        <MarkdownRenderer contentHtml={contentHtml} className="paper-prose" />
      </div>
    </div>
  );
}
