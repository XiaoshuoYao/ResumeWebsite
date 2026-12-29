/**
 * A project as a set of slides, before it is typeset (see
 * components/projector/film.ts). Made from the project's markdown by
 * lib/deck.ts, so there is one text to keep up to date.
 */

export interface Run {
  t: string;
  /** bold */
  b?: 1;
  /** italic */
  i?: 1;
  /** code */
  c?: 1;
}

export type DeckBlock =
  | { k: "p"; runs: Run[] }
  /** a list item; `n` is its number in an ordered list */
  | { k: "li"; runs: Run[]; n?: number }
  /** a row of a table, or a labelled line of a code block */
  | { k: "row"; head: Run[]; runs: Run[] }
  | { k: "code"; text: string }
  | { k: "img"; src: string; alt: string }
  | { k: "video"; src: string }
  | { k: "youtube"; id: string }
  | { k: "demo"; src: string; poster?: string };

export interface DeckSection {
  /** the heading above this one, if it has one */
  over?: string;
  title: string;
  blocks: DeckBlock[];
}

export interface Deck {
  /** "Balloon" */
  name: string;
  /** "Physics-Based Balloon Control Game" */
  sub: string;
  year: string;
  tech: string[];
  sections: DeckSection[];
  github?: string;
  demo?: string;
  download?: string;
}

export type DeckPair = { en: Deck; zh: Deck };
