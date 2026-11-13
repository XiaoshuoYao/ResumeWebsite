/**
 * Project scenes follow the reader. The "stops" of a page are its opening, the
 * middle of every passage of the write-up, and its end; the story position is
 * a float that is 0 at the top, n in the middle of passage n, and
 * stops.length - 1 at the very bottom.
 */
export interface Story {
  stops: number[];
  sections: HTMLElement[];
  hero: HTMLElement | null;
}

export function measureStory(host: HTMLElement): Story {
  const article: ParentNode = host.closest(".project") ?? document;
  const sections = Array.from(article.querySelectorAll<HTMLElement>(".project-section"));
  const hero = article.querySelector<HTMLElement>(".project-hero__inner");
  const vh = window.innerHeight;
  const y = window.scrollY;
  const stops = [vh / 2];
  for (const el of sections) {
    const r = el.getBoundingClientRect();
    stops.push(r.top + y + r.height / 2);
  }
  stops.push(Math.max(document.documentElement.scrollHeight - vh / 2, vh / 2 + 1));
  for (let i = 1; i < stops.length; i++) if (stops[i] <= stops[i - 1]) stops[i] = stops[i - 1] + 1;
  return { stops, sections, hero };
}

export function storyAt(story: Story): number {
  const { stops } = story;
  const yv = window.scrollY + window.innerHeight / 2;
  let i = 0;
  while (i < stops.length - 2 && yv > stops[i + 1]) i++;
  const f = (yv - stops[i]) / (stops[i + 1] - stops[i]);
  return i + (f < 0 ? 0 : f > 1 ? 1 : f);
}
