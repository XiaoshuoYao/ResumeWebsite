import * as THREE from "three";
import type { Deck } from "@/lib/deckTypes";
import { forgetWidths, loadFaces, setPages, type FilmWords, type Format, type Page, type Stock } from "./film";
import type { Seen } from "./light";

/**
 * The slides of one project while it is shown: which there are, and the film
 * of the one in the gate and its neighbours. Film is drawn shortly before it
 * is needed and let go again, so a deck of any length costs four pictures.
 */

const KEEP = 2;

interface Film {
  map: THREE.Texture;
  tone: THREE.Color;
  dense: number;
  video?: HTMLVideoElement;
}

const GREY = new THREE.Color(0.18, 0.18, 0.18);

/** the colour of a picture taken as a whole */
export function toneOf(source: CanvasImageSource, out: THREE.Color) {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 6;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) return out;
    g.drawImage(source, 0, 0, 6, 6);
    const px = g.getImageData(0, 0, 6, 6).data;
    const one = new THREE.Color();
    let r = 0;
    let gr = 0;
    let b = 0;
    for (let k = 0; k < px.length; k += 4) {
      one.setRGB(px[k] / 255, px[k + 1] / 255, px[k + 2] / 255, THREE.SRGBColorSpace);
      r += one.r;
      gr += one.g;
      b += one.b;
    }
    const n = px.length / 4;
    out.setRGB(r / n, gr / n, b / n);
  } catch {
    /* a picture that may not be read: it keeps the colour it had */
  }
  return out;
}

export class Reel {
  pages: Page[] = [];
  /** the film is set: the number of pages is known */
  ready = false;
  private films = new Map<number, Film>();
  private busy = new Set<number>();
  private pictures = new Map<string, Promise<HTMLImageElement | null>>();
  private fmt: Format;
  private dead = false;
  private round = 0;
  private at = 0;

  constructor(
    private o: {
      deck: Deck;
      stock: Stock;
      words: FilmWords;
      cover: HTMLImageElement | null;
      fmt: Format;
      /** device pixels per CSS pixel */
      ratio: number;
      aniso: number;
      changed: () => void;
    }
  ) {
    this.fmt = o.fmt;
    // the faces are usually there in no time; a slow one must not hold the show up
    const late = new Promise<void>((r) => window.setTimeout(r, 1200));
    const faces = loadFaces(o.deck, o.stock);
    void Promise.race([faces, late]).then(() => this.set());
    void faces.then(() => {
      if (!this.ready) return;
      forgetWidths();
      this.set();
    });
  }

  /** the size it is seen at has changed */
  refit(fmt: Format, ratio: number) {
    if (fmt.w === this.fmt.w && fmt.h === this.fmt.h && ratio === this.o.ratio) return;
    this.fmt = fmt;
    this.o.ratio = ratio;
    if (this.ready) this.set();
  }

  private set() {
    const g = document.createElement("canvas").getContext("2d");
    if (this.dead || !g) return;
    // where we are in it, in words: the same place in the new pages
    const here = this.pages[this.at];
    const share = this.pages.length > 1 ? this.at / (this.pages.length - 1) : 0;
    this.pages = setPages(g, this.o.deck, this.o.stock, this.fmt, this.o.words);
    this.ready = true;
    this.round++;
    this.busy.clear();
    this.films.forEach((_, i) => this.drop(i));
    if (here) {
      const same = this.pages.findIndex((p) => p.kind === here.kind && p.text === here.text);
      this.at = same >= 0 ? same : Math.round(share * (this.pages.length - 1));
    }
    this.want(this.at);
    this.o.changed();
  }

  /** counts how often it has been typeset */
  get edition() {
    return this.round;
  }

  /** nothing plays any more */
  quiet() {
    this.films.forEach((f) => f.video?.pause());
  }

  get index() {
    return this.at;
  }

  /** the page in the gate */
  turn(i: number) {
    this.at = i;
    this.want(i);
    this.films.forEach((f, k) => {
      if (!f.video) return;
      if (k === i) void f.video.play().catch(() => {});
      else f.video.pause();
    });
  }

  /** the picture on the first one has arrived */
  setCover(img: HTMLImageElement) {
    this.o.cover = img;
    this.busy.delete(0);
    this.drop(0);
    this.want(this.at);
  }

  /** a video is on the wall: it has to be drawn again for every frame */
  get running() {
    const v = this.films.get(this.at)?.video;
    return !!v && !v.paused;
  }

  /** makes the film for a page and the ones next to it; the page itself first */
  want(i: number) {
    if (!this.ready) return;
    this.films.forEach((_, k) => {
      if (Math.abs(k - i) > KEEP) this.drop(k);
    });
    for (const k of [i, i + 1, i - 1, i + 2]) if (this.pages[k]) void this.draw(k);
  }

  private load(src: string) {
    let p = this.pictures.get(src);
    if (!p) {
      p = new Promise((done) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.decoding = "async";
        img.onload = () => done(img);
        img.onerror = () => done(null);
        img.src = src;
      });
      this.pictures.set(src, p);
    }
    return p;
  }

  private async draw(i: number) {
    if (this.films.has(i) || this.busy.has(i)) return;
    this.busy.add(i);
    const round = this.round;
    const page = this.pages[i];
    if (!page.size) {
      this.films.set(i, this.moving(i, page.src ?? ""));
      this.busy.delete(i);
      this.o.changed();
      return;
    }
    const img = page.kind === "cover" ? this.o.cover : page.img ? await this.load(page.img) : null;
    // one picture a frame: each takes a few milliseconds
    if (i !== this.at) await new Promise((r) => window.setTimeout(r, 30 + 40 * Math.abs(i - this.at)));
    if (this.dead || round !== this.round) return;
    this.busy.delete(i);
    if (Math.abs(i - this.at) > KEEP) return;
    const [w, h] = page.size;
    // as fine as the screen: from the show's place it is seen pixel for pixel (view.ts)
    const k = Math.min(this.o.ratio, 3000 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    const g = c.getContext("2d", { alpha: false });
    if (!g) return;
    g.scale(c.width / w, c.height / h);
    page.paint(g, img);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = this.o.aniso;
    this.films.set(i, { map, tone: toneOf(c, GREY.clone()), dense: c.width / page.win[0] });
    this.o.changed();
  }

  /** a film that moves: the page's video */
  private moving(i: number, src: string): Film {
    const video = document.createElement("video");
    video.src = src;
    video.muted = video.loop = video.playsInline = true;
    video.preload = "metadata";
    const map = new THREE.VideoTexture(video);
    map.colorSpace = THREE.SRGBColorSpace;
    // out of focus it is read from its smaller copies, like the others
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    const film: Film = { map, tone: GREY.clone(), dense: 500, video };
    video.addEventListener("loadeddata", () => {
      film.dense = video.videoWidth / 3.6;
      toneOf(video, film.tone);
      this.o.changed();
    });
    if (i === this.at) void video.play().catch(() => {});
    return film;
  }

  private drop(i: number) {
    const f = this.films.get(i);
    if (!f) return;
    f.map.dispose();
    if (f.video) {
      f.video.pause();
      f.video.removeAttribute("src");
      f.video.load();
    }
    this.films.delete(i);
  }

  film(i: number) {
    return this.films.get(i) ?? null;
  }
  tone(i: number) {
    return this.films.get(i)?.tone ?? GREY;
  }
  /** page `i` in the gate, `y` cm of film above where it belongs as the wall shows it */
  seen(i: number, y: number): Seen | null {
    const p = this.pages[i];
    if (!p) return null;
    const f = this.films.get(i);
    return {
      map: f?.map ?? null,
      x: 0,
      y,
      roll: 0,
      win: p.win,
      drop: p.kind === "cover" ? 0.3 : 0,
      dense: f?.dense ?? 400,
      coded: !!f?.video,
    };
  }

  dispose() {
    this.dead = true;
    this.films.forEach((_, i) => this.drop(i));
  }
}
