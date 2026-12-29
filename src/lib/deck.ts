import fs from "fs";
import path from "path";
import matter from "gray-matter";
import { remark } from "remark";
import gfm from "remark-gfm";
import type { ProjectFrontmatter } from "@/lib/projects";
import type { Locale } from "@/lib/i18n";
import type { Deck, DeckBlock, DeckPair, DeckSection, Run } from "@/lib/deckTypes";

const directory = path.join(process.cwd(), "content/projects");

/** the parts of a markdown tree that are read here */
interface Node {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  url?: string;
  alt?: string | null;
  children?: Node[];
}

const plain = (n: Node): string => n.value ?? (n.children ?? []).map(plain).join("");

function runsOf(nodes: Node[], style: Omit<Run, "t"> = {}): Run[] {
  const out: Run[] = [];
  const add = (r: Run) => {
    const last = out[out.length - 1];
    if (last && last.b === r.b && last.i === r.i && last.c === r.c) last.t += r.t;
    else if (r.t) out.push(r);
  };
  for (const n of nodes) {
    if (n.type === "text") add({ t: (n.value ?? "").replace(/\s*\n\s*/g, " "), ...style });
    else if (n.type === "inlineCode") add({ t: n.value ?? "", ...style, c: 1 });
    else if (n.type === "strong") runsOf(n.children ?? [], { ...style, b: 1 }).forEach(add);
    else if (n.type === "emphasis") runsOf(n.children ?? [], { ...style, i: 1 }).forEach(add);
    else if (n.type === "break") add({ t: " ", ...style });
    else if (n.children) runsOf(n.children, style).forEach(add);
  }
  // "用**图（Graph）**来": next to Chinese letters the stars are not always read as stress
  return out.flatMap((r) =>
    r.c || r.b || !r.t.includes("**")
      ? [r]
      : r.t
          .split(/\*\*(.+?)\*\*/)
          .map((t, i): Run => (i % 2 ? { ...r, t, b: 1 } : { ...r, t }))
          .filter((x) => x.t)
  );
}

/** pictures and players inside raw HTML */
function mediaIn(html: string): DeckBlock | null {
  const tube = /youtube(?:-nocookie)?\.com\/embed\/([\w-]+)/i.exec(html);
  if (tube) return { k: "youtube", id: tube[1] };
  const video = /<video\b[^>]*?\ssrc="([^"]+)"/i.exec(html);
  if (video) return { k: "video", src: video[1] };
  return null;
}

function blocksOf(n: Node): DeckBlock[] {
  switch (n.type) {
    case "html": {
      const m = mediaIn(n.value ?? "");
      return m ? [m] : [];
    }
    case "paragraph": {
      const out: DeckBlock[] = [];
      let text: Node[] = [];
      const flush = () => {
        const runs = runsOf(text);
        if (runs.some((r) => r.t.trim())) out.push({ k: "p", runs });
        text = [];
      };
      for (const c of n.children ?? []) {
        if (c.type === "image") {
          flush();
          out.push({ k: "img", src: c.url ?? "", alt: c.alt ?? "" });
        } else if (c.type === "html") {
          const m = mediaIn(c.value ?? "");
          if (m) {
            flush();
            out.push(m);
          }
        } else text.push(c);
      }
      flush();
      return out;
    }
    case "list":
      return (n.children ?? []).map((item, i) => ({
        k: "li" as const,
        runs: runsOf((item.children ?? []).flatMap((c, j) => (j ? [{ type: "text", value: " " }, c] : [c]))),
        ...(n.ordered ? { n: (n.start ?? 1) + i } : {}),
      }));
    case "code": {
      const lines = (n.value ?? "").split("\n").filter((l) => l.trim());
      const parts = lines.map((l) => /^(\S{1,8}):\s+(.*)$/.exec(l.trim()));
      if (lines.length > 1 && parts.every(Boolean)) {
        return parts.map((p) => ({ k: "row" as const, head: [{ t: p![1], b: 1 as const }], runs: [{ t: p![2] }] }));
      }
      return [{ k: "code", text: n.value ?? "" }];
    }
    case "table":
      // the first row only names the columns
      return (n.children ?? []).slice(1).map((row) => {
        const [head, ...rest] = row.children ?? [];
        return {
          k: "row" as const,
          head: runsOf(head?.children ?? [], { b: 1 }),
          runs: rest.flatMap((cell, i) => [...(i ? [{ t: "  " }] : []), ...runsOf(cell.children ?? [])]),
        };
      });
    case "blockquote":
      return (n.children ?? []).flatMap(blocksOf);
    default:
      return [];
  }
}

function deckOf(file: string, locale: Locale, base?: ProjectFrontmatter): Deck {
  const { data, content } = matter(fs.readFileSync(file, "utf8"));
  // the Chinese files leave out what does not depend on the language
  const fm = { ...base, ...data } as ProjectFrontmatter;
  const title = (locale === "zh" && (data.title_zh ?? data.title)) || fm.title;
  const [name, ...rest] = title.split(/\s+[—–-]\s+/);
  const year = new Date(fm.date).getUTCFullYear();

  const tree = remark().use(gfm).parse(content) as unknown as Node;
  const sections: DeckSection[] = [];
  let h2 = "";
  let current: DeckSection | null = null;
  for (const n of tree.children ?? []) {
    if (n.type === "heading") {
      const text = plain(n);
      if ((n.depth ?? 2) <= 2) h2 = text;
      current = { title: text, blocks: [], ...((n.depth ?? 2) > 2 && h2 ? { over: h2 } : {}) };
      sections.push(current);
      continue;
    }
    const blocks = blocksOf(n);
    if (!blocks.length) continue;
    if (!current) {
      current = { title: name, blocks: [] };
      sections.push(current);
    }
    current.blocks.push(...blocks);
  }
  // something to try in the browser comes first
  if (fm.webDemo) {
    sections.unshift({ title: name, blocks: [{ k: "demo", src: `${fm.webDemo}/index.html`, poster: fm.webDemoPoster }] });
  }

  return {
    name,
    sub: rest.join(" — "),
    year: Number.isNaN(year) ? "" : String(year),
    tech: fm.tech ?? [],
    sections: sections.filter((s) => s.blocks.length),
    github: fm.github,
    demo: fm.demo,
    download: fm.download,
  };
}

/** A project's slides in both languages (English where there is no Chinese file). */
export function getDecks(slug: string, frontmatter: ProjectFrontmatter): DeckPair {
  const en = path.join(directory, `${slug}.md`);
  const zh = path.join(directory, "zh", `${slug}.md`);
  return {
    en: deckOf(en, "en", frontmatter),
    zh: deckOf(fs.existsSync(zh) ? zh : en, "zh", frontmatter),
  };
}
