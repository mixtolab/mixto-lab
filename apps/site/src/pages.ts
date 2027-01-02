/** The two pages of the site, the front one and the privacy policy, in each language. */
import { logoPaths } from "./logo";
import { en } from "./words/en";
import { es } from "./words/es";
import type { Pausable, Words } from "./words/words";

export const SITE = "https://mixtolab.com";
const CODE = "https://github.com/mixtolab/mixto-lab";
export const DOWNLOAD = `${CODE}/releases/download/desktop-latest/mixto-lab-mac-arm64.dmg`;
const TRY = `git clone ${CODE}.git
cd mixto-lab/deploy/server
TLS_MODE=internal HTTP_PORT=8080 HTTPS_PORT=8443 ./install.sh localhost`;

const safe = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
/** A text with links written as `[words](address)`. */
const linked = (text: string) =>
  safe(text).replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, words: string, to: string) => {
    const link = `<a href="${to}">${words}</a>`;
    return to.startsWith("mailto:") ? mail(link) : link;
  });
/** Cloudflare hides the addresses it finds behind a script: these marks tell it to leave this one. */
const mail = (html: string) => `<!--email_off-->${html}<!--/email_off-->`;
const each = <T>(list: T[], draw: (item: T, place: number) => string) => list.map(draw).join("");

const logo = (label: string) =>
  `<svg class="logo" role="img" aria-label="${safe(label)}" viewBox="0 0 821 160">${logoPaths}</svg>`;

/** The arches of the front page when there is no light to draw: heights in the same scale. */
const ARCHES = [1.5, 2.5, 1.9, 3.3, 2.7];
const still = `<svg class="still" aria-hidden="true" viewBox="0 0 500 400" preserveAspectRatio="xMinYMax slice"><defs><linearGradient id="glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="glass-high"/><stop offset="1" class="glass-low"/></linearGradient></defs>${each(
  ARCHES,
  (tall, i) => {
    const x = 20 + i * 100;
    const top = 400 - tall * 100;
    return `<path fill="url(#glass)" d="M${x} 400V${top + 30}a30 30 0 0 1 60 0V400z"/>`;
  },
)}</svg>`;

const both = (name: string, alt: string, size: string) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="/images/${name}-dark.webp"><img src="/images/${name}-light.webp" alt="${safe(alt)}" ${size} loading="lazy" decoding="async"></picture>`;

interface Page {
  path: string;
  title: string;
  description: string;
  /** The same page in the other language. */
  twin: string;
  body: string;
  scripts?: string;
}

function frame(w: Words, { path, title, description, twin, body, scripts = "" }: Page) {
  const here = w.lang;
  const there = w.other.lang;
  return `<!doctype html>
<html lang="${here}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safe(title)}</title>
<meta name="description" content="${safe(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1a1a19" media="(prefers-color-scheme: dark)">
<link rel="canonical" href="${SITE}${path}">
<link rel="alternate" hreflang="${here}" href="${SITE}${path}">
<link rel="alternate" hreflang="${there}" href="${SITE}${twin}">
<meta property="og:type" content="website">
<meta property="og:title" content="${safe(title)}">
<meta property="og:description" content="${safe(description)}">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:image" content="${SITE}/images/link-preview.png">
<link rel="icon" type="image/png" sizes="32x32" href="/images/favicon-32.png">
<link rel="apple-touch-icon" href="/images/apple-touch-icon.png">
<link rel="preload" href="/fonts/geist-variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css">
${scripts}</head>
<body>
${body}
<footer class="foot">
<div class="foot-in">
<div>${logo("Mixto Lab")}<p>${safe(w.foot.license)}</p></div>
<nav aria-label="${safe(w.foot.label)}">
<a href="${CODE}">${safe(w.foot.code)}</a>
<a href="${CODE}/releases">${safe(w.foot.versions)}</a>
<a href="${w.privacyPath}">${safe(w.foot.privacy)}</a>
${mail('<a href="mailto:hola@mixtolab.com">hola@mixtolab.com</a>')}
</nav>
</div>
</footer>
</body>
</html>
`;
}

const top = (w: Words, twin: string) => `<header class="top">
<a class="home" href="${w.home}">${logo(w.nav.home)}</a>
<nav aria-label="${safe(w.nav.label)}">
<a href="${CODE}">${safe(w.nav.github)}</a>
<a href="${w.privacyPath}">${safe(w.nav.privacy)}</a>
<a href="${twin}" lang="${w.other.lang}" hreflang="${w.other.lang}">${safe(w.other.name)}</a>
</nav>
</header>`;

/** Stops what moves and starts it again. It is seen once there is something moving. */
const pauseButton = ({ pause, play }: Pausable) =>
  `<button class="pause" type="button" data-pause="${safe(pause)}" data-play="${safe(play)}"><svg aria-hidden="true" viewBox="0 0 16 16"><path class="when-moving" d="M4 3h3v10H4zM9 3h3v10H9z"/><path class="when-stopped" d="M5 3l8 5-8 5z"/></svg></button>`;

function front(w: Words, twin: string) {
  const { hero, steps, agent, data, run } = w;
  return `<div class="hero" data-hero data-scene="still">
<div class="scene" aria-hidden="true">${still}<canvas></canvas></div>
${top(w, twin)}
<main class="words" data-words>
<h1>${each(hero.title, (line) => `<span>${safe(line)}</span> `)}</h1>
<p class="lead">${safe(hero.lead)}</p>
<p class="ways"><a class="button" href="${DOWNLOAD}">${safe(hero.download)}</a><a class="quiet" href="#server">${safe(hero.server)}</a></p>
</main>
${pauseButton(hero)}
</div>
<div class="sheet">
<section class="steps" aria-labelledby="steps">
<h2 id="steps">${safe(steps.title)}</h2>
<ol>
<li class="step low">
<div class="bay"><div class="arch"><ul class="sources">${each(steps.connect.sources, (s) => `<li>${safe(s)}</li>`)}</ul></div></div>
<h3>${safe(steps.connect.title)}</h3><p>${safe(steps.connect.text)}</p>
</li>
<li class="step middle">
<div class="bay"><div class="arch"><div class="metric"><span class="metric-name">${safe(steps.define.name)}</span><span class="metric-value">${safe(steps.define.value)}</span><code><span>${safe(steps.define.formula[0])}</span><span>${safe(steps.define.formula[1])}</span></code></div></div></div>
<h3>${safe(steps.define.title)}</h3><p>${safe(steps.define.text)}</p>
</li>
<li class="step high">
<div class="bay"><div class="arch"><div class="phone">${both("phone", steps.read.alt, 'width="512" height="1020"')}</div></div></div>
<h3>${safe(steps.read.title)}</h3><p>${safe(steps.read.text)}</p>
</li>
</ol>
</section>
<section class="agent" aria-labelledby="agent">
<div class="agent-words">
<h2 id="agent">${safe(agent.title)}</h2>
<p class="lead">${safe(agent.text)}</p>
</div>
<div class="film" data-film>
<picture>
<source media="(max-width: 40rem) and (prefers-color-scheme: dark)" srcset="/images/agent-chat-dark.webp" width="406" height="500">
<source media="(max-width: 40rem)" srcset="/images/agent-chat-light.webp" width="406" height="500">
<source media="(prefers-color-scheme: dark)" srcset="/images/agent-still-dark.webp" data-moving="/images/agent-dark.webp">
<source srcset="/images/agent-still-light.webp" data-moving="/images/agent-light.webp">
<img src="/images/agent-still-light.webp" alt="${safe(agent.alt)}" width="1200" height="720" loading="lazy" decoding="async">
</picture>
${pauseButton(agent)}
</div>
<ul class="points">${each(agent.points, ([head, text]) => `<li><strong>${safe(head)}</strong> ${safe(text)}</li>`)}</ul>
</section>
<section class="data" aria-labelledby="data">
<div class="data-in">
<div><h2 id="data">${safe(data.title)}</h2>
<p class="lead">${safe(data.text)}</p>
<p><a class="button inverse" href="${w.privacyPath}">${safe(data.link)}</a></p></div>
<dl>${each(data.out, ([where, when]) => `<div><dt>${safe(where)}</dt><dd>${safe(when)}</dd></div>`)}</dl>
</div>
</section>
<section class="run" aria-labelledby="run">
<h2 id="run">${safe(run.title)}</h2>
<div class="run-in">
<div><h3>${safe(run.mac.title)}</h3><p>${safe(run.mac.text)}</p>
<p><a class="button" href="${DOWNLOAD}">${safe(hero.download)}</a></p><p class="note">${safe(run.mac.note)}</p></div>
<div id="server"><h3>${safe(run.server.title)}</h3><p>${safe(run.server.text)}</p>
<pre tabindex="0"><code>${safe(TRY)}</code></pre>
<p><a href="${CODE}/blob/main/docs/installation.md">${safe(run.server.guide)}</a></p></div>
</div>
</section>
</div>`;
}

function privacy(w: Words, twin: string) {
  const p = w.privacy;
  return `<div class="paper">
${top(w, twin)}
<main class="policy">
<h1>${safe(p.title)}</h1>
<p class="note">${safe(p.updated)}</p>
<p class="lead">${safe(p.lead)}</p>
${each(
  p.sections,
  (s) => `<section aria-labelledby="${s.id}"><h2 id="${s.id}">${safe(s.title)}</h2>
<div>${each(s.body ?? [], (text) => `<p>${linked(text)}</p>`)}${
    s.list
      ? `<dl>${each(s.list, ([head, text]) => `<div><dt>${safe(head)}</dt><dd>${linked(text)}</dd></div>`)}</dl>`
      : ""
  }</div></section>
`,
)}</main>
</div>`;
}

/** What is seen at an address that does not exist. There is one for everybody: it speaks both languages. */
const lost = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found · Mixto Lab</title>
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<link rel="icon" type="image/png" sizes="32x32" href="/images/favicon-32.png">
<link rel="stylesheet" href="/site.css">
</head>
<body>
<header class="top"><a class="home" href="/">${logo(en.nav.home)}</a></header>
<main class="policy">
<h1>${safe(en.lost.title)}</h1>
<p class="lead">${safe(en.lost.text)} <a href="${en.home}">${safe(en.lost.link)}</a></p>
<p class="lead" lang="es">${safe(es.lost.text)} <a href="${es.home}">${safe(es.lost.link)}</a></p>
</main>
</body>
</html>
`;

/** Each file of the site that is a page. */
export function pages(): { path: string; html: string }[] {
  const all = [en, es].flatMap((w) => {
    const twin = w === en ? es : en;
    return [
      {
        path: `${w.home}index.html`,
        html: frame(w, {
          path: w.home,
          title: w.title,
          description: w.description,
          twin: twin.home,
          body: front(w, twin.home),
          scripts: '<script type="module" src="/light.js"></script>\n',
        }),
      },
      {
        path: `${w.privacyPath}index.html`,
        html: frame(w, {
          path: w.privacyPath,
          title: w.privacy.metaTitle,
          description: w.privacy.description,
          twin: twin.privacyPath,
          body: privacy(w, twin.privacyPath),
        }),
      },
    ];
  });
  return [...all, { path: "404.html", html: lost }];
}
