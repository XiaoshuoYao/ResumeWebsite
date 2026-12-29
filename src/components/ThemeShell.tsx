"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { isProjectPath } from "@/lib/themes";

/**
 * Wraps the whole page (nav + main + footer) and tells the stylesheets which
 * kind of page it is. The whole site is on paper: a project's own colours are
 * on its slides (components/projector/film.ts).
 */
export default function ThemeShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  const page = pathname === "/" ? "home" : isProjectPath(pathname) ? "project" : "page";

  return (
    <div className="theme-root" data-theme="paper" data-page={page}>
      {children}
    </div>
  );
}
