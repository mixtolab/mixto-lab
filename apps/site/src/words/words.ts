/** Everything the site says, in one language. Both carry the same pieces: without one, it does not compile. */
export interface Words {
  lang: string;
  home: string;
  privacyPath: string;
  other: { lang: string; name: string };
  title: string;
  description: string;
  nav: { label: string; privacy: string; github: string; home: string };
  hero: { title: string[]; lead: string; download: string; server: string } & Pausable;
  steps: {
    title: string;
    connect: Titled & { sources: string[] };
    define: Titled & { name: string; formula: [string, string]; value: string };
    read: Titled & { alt: string };
  };
  agent: Titled & { points: Pair[]; alt: string } & Pausable;
  data: Titled & { out: Pair[]; link: string };
  run: { title: string; mac: Titled & { note: string }; server: Titled & { guide: string } };
  lost: Titled & { link: string };
  foot: { label: string; license: string; code: string; versions: string; privacy: string };
  privacy: {
    title: string;
    metaTitle: string;
    description: string;
    updated: string;
    lead: string;
    sections: Section[];
  };
}

/** A text of the policy can carry links, written as `[words](address)`. */
export interface Section {
  id: string;
  title: string;
  body?: string[];
  list?: Pair[];
}

export interface Pausable {
  pause: string;
  play: string;
}

/** What something is called, and what is said of it. */
type Pair = [string, string];
interface Titled {
  title: string;
  text: string;
}
