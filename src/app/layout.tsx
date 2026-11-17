import type { Metadata } from "next";
import "./globals.css";
import "@/styles/ink.css";
import "@/styles/project.css";
import "@/styles/theme-comic.css";
import "@/styles/theme-fairytale.css";
import "@/styles/theme-scifi.css";
import "@/styles/theme-blueprint.css";
import { fontVariables } from "./fonts";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import ThemeShell from "@/components/ThemeShell";
import PageTransition from "@/components/transition/PageTransition";
import { LanguageProvider } from "@/contexts/LanguageContext";
import { getAllProjects } from "@/lib/projects";
import { resolveTheme, type Theme } from "@/lib/themes";

export const metadata: Metadata = {
  title: "Xiaoshuo Yao",
  description: "Personal website of Xiaoshuo Yao — Designer, Technical Designer, Engineer",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const projectThemes: Record<string, Theme> = {};
  for (const p of getAllProjects()) {
    projectThemes[p.slug] = resolveTheme(p.slug, p.frontmatter.theme);
  }

  return (
    <html lang="en">
      <body className={`${fontVariables} antialiased`}>
        {/* without JS nothing can "write" the page, so show the ink as already dry */}
        <noscript>
          <style>{`.ink-char,.ink-fade,span[data-ink]{opacity:1!important;transform:none!important}.ink-fade-out{display:none!important}path[data-ink]{stroke-dashoffset:0!important;visibility:visible!important}.home-hero{height:auto!important}`}</style>
        </noscript>
        <LanguageProvider>
          <ThemeShell projectThemes={projectThemes}>
            <Navbar />
            <main className="relative flex-1">{children}</main>
            <Footer />
          </ThemeShell>
          <PageTransition projectThemes={projectThemes} />
        </LanguageProvider>
      </body>
    </html>
  );
}
