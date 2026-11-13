interface MarkdownRendererProps {
  contentHtml: string;
  className?: string;
}

/** Renders pre-built markdown HTML. All styling comes from CSS (`.md`, `.paper-prose`, theme files). */
export default function MarkdownRenderer({ contentHtml, className = "md" }: MarkdownRendererProps) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: contentHtml }} />;
}
