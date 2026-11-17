/**
 * An embedded YouTube player is not put in the page until the visitor asks for
 * it: a player starting up stalls rendering for about half a second, which
 * showed as a hitch in the 3D scene shortly after a project opened. Until then
 * its place is taken by a poster, the video's own thumbnail as a link to the
 * video. A plain click turns it into the player; without JavaScript, or with a
 * modifier key, the link opens the video on YouTube.
 */

const PLAYER =
  /<iframe\b[^>]*?\ssrc="https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([\w-]+)[^"]*"[^>]*>\s*<\/iframe>/gi;

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Swaps every YouTube `<iframe>` in `html` for its poster. `label` is what a screen reader calls the link. */
export function posterEmbeds(html: string, label: string) {
  return html.replace(PLAYER, (player: string, id: string) => {
    // the poster takes over the player's inline style, so it has the same box
    const style = (/\sstyle="([^"]*)"/i.exec(player)?.[1] ?? "").replace(/;\s*$/, "");
    const poster = `--poster:url(https://i.ytimg.com/vi/${id}/maxresdefault.jpg)`;
    return (
      `<a class="video-poster" href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener noreferrer"` +
      ` aria-label="${esc(label)}" data-player="${esc(player)}" style="${style ? style + ";" : ""}${poster}">` +
      `<span class="video-poster__play" aria-hidden="true"></span></a>`
    );
  });
}

/** Puts the player where its poster is and starts it. False if the poster carries no player. */
export function playPoster(poster: HTMLElement) {
  const holder = document.createElement("template");
  holder.innerHTML = poster.dataset.player ?? "";
  const frame = holder.content.querySelector("iframe");
  if (!frame) return false;
  const src = frame.getAttribute("src") ?? "";
  frame.setAttribute("src", src + (src.includes("?") ? "&" : "?") + "autoplay=1");
  poster.replaceWith(frame);
  frame.focus();
  return true;
}
