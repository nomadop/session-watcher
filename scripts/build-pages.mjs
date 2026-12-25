import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import markedKatex from 'marked-katex-extension';
import GithubSlugger from 'github-slugger';

const __dirname = dirname(fileURLToPath(import.meta.url));

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const ROOT = join(__dirname, '..');
const OUT = join(ROOT, '.pages');
const SITE_DOCS = join(ROOT, 'site', 'docs');
const SITE_ESSAYS = join(ROOT, 'site', 'essays');
const PUBLIC = join(ROOT, 'public');
const BASE_URL = 'https://nomadop.github.io/session-watcher';
const BASE_PATH = '/session-watcher';

// Load manifests
const { docs } = await import(join(__dirname, 'docs-manifest.mjs'));
const { essays } = await import(join(__dirname, 'essays-manifest.mjs'));

// Setup marked with KaTeX
const marked = new Marked();
marked.use(markedKatex({ throwOnError: false }));

// Custom heading renderer to emit id attributes for anchor linking (uses github-slugger for consistency)
const headingSlugger = new GithubSlugger();
marked.use({
  renderer: {
    heading({ text, depth }) {
      const raw = text.replace(/<[^>]*>/g, '');
      return `<h${depth} id="${headingSlugger.slug(raw)}">${text}</h${depth}>\n`;
    }
  }
});

function readAndValidateMarkdown(filePath, label) {
  if (!existsSync(filePath)) {
    console.error(`Source file missing: ${filePath}`);
    process.exit(1);
  }
  const content = readFileSync(filePath, 'utf8');

  // Validate: exactly one H1 as first heading, must be at start of file
  const contentNoFences = content.replace(/^```[^]*?^```/gm, '');
  const firstHeading = contentNoFences.match(/^(#{1,6})\s/);
  if (!firstHeading || firstHeading[1] !== '#') {
    console.error(`${label}: first heading must be a single H1 at start of file`);
    process.exit(1);
  }
  const h1Count = (contentNoFences.match(/^# /gm) || []).length;
  if (h1Count !== 1) {
    console.error(`${label}: must have exactly one H1, found ${h1Count}`);
    process.exit(1);
  }

  return content;
}

// Copy KaTeX CSS + fonts to output (done after clean, before page generation)
const KATEX_DIST = join(ROOT, 'node_modules', 'katex', 'dist');

// --- Step 1: Clean output ---
rmSync(OUT, { recursive: true, force: true });

// --- Step 2: Copy public/ → .pages/ ---
cpSync(PUBLIC, OUT, { recursive: true, filter: (src) => !src.endsWith('.DS_Store') });

// --- Step 2b: Copy KaTeX assets (CSS + fonts) ---
const katexOut = join(OUT, 'assets', 'katex');
mkdirSync(katexOut, { recursive: true });
cpSync(join(KATEX_DIST, 'katex.min.css'), join(katexOut, 'katex.min.css'));
cpSync(join(KATEX_DIST, 'fonts'), join(katexOut, 'fonts'), { recursive: true });

// --- Step 3: Validate manifests ---
for (const page of docs) {
  if (!page.slug || !page.title || !page.description) {
    console.error(`Docs manifest entry missing required fields: ${JSON.stringify(page)}`);
    process.exit(1);
  }
}

for (const essay of essays) {
  if (
    !essay.slug ||
    !essay.date ||
    !essay.en?.title ||
    !essay.en?.description ||
    !essay.zh?.title ||
    !essay.zh?.description
  ) {
    console.error(`Essays manifest entry missing required fields: ${JSON.stringify(essay)}`);
    process.exit(1);
  }
}

// --- Step 4: Read and validate source docs & essays ---
const sources = new Map();
for (const page of docs) {
  const filePath = join(SITE_DOCS, `${page.slug}.md`);
  sources.set(page.slug, readAndValidateMarkdown(filePath, `${page.slug}.md`));
}

const essaySources = { en: new Map(), zh: new Map() };
for (const essay of essays) {
  for (const lang of ['en', 'zh']) {
    const filePath = join(SITE_ESSAYS, `${essay.slug}.${lang}.md`);
    essaySources[lang].set(essay.slug, readAndValidateMarkdown(filePath, `${essay.slug}.${lang}.md`));
  }
}

// --- Step 5: Copy raw markdown → .pages/docs/*.md & .pages/essays/**/*.md ---
const docsOut = join(OUT, 'docs');
mkdirSync(docsOut, { recursive: true });
for (const page of docs) {
  writeFileSync(join(docsOut, `${page.slug}.md`), sources.get(page.slug));
}

const essaysOut = join(OUT, 'essays');
const essaysZhOut = join(essaysOut, 'zh');
mkdirSync(essaysOut, { recursive: true });
mkdirSync(essaysZhOut, { recursive: true });
for (const essay of essays) {
  writeFileSync(join(essaysOut, `${essay.slug}.md`), essaySources.en.get(essay.slug));
  writeFileSync(join(essaysZhOut, `${essay.slug}.md`), essaySources.zh.get(essay.slug));
}

// --- Step 6: Render HTML for docs & essays ---
const NAV_STYLE = `
body { max-width: 48rem; margin: 0 auto; padding: 1rem; font-family: system-ui, sans-serif; line-height: 1.6; color: #1a1a1a; }
nav { border-bottom: 1px solid #e0e0e0; padding-bottom: 0.5rem; margin-bottom: 2rem; }
nav a, nav strong { margin-right: 0.75rem; text-decoration: none; }
nav a { color: #0066cc; }
nav a:hover { text-decoration: underline; }
footer { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid #e0e0e0; font-size: 0.875rem; color: #666; }
footer a { color: #0066cc; text-decoration: none; }
footer a:hover { text-decoration: underline; }
img { max-width: 100%; height: auto; display: block; margin: 1.5rem auto; }
pre { background: #f5f5f5; padding: 1rem; overflow-x: auto; border-radius: 4px; }
code { font-size: 0.9em; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ddd; padding: 0.5rem; text-align: left; }
th { background: #f9f9f9; }
`.trim();

const ESSAY_STYLE = `
:root {
  --bg: #fcfcfb;
  --surface: #ffffff;
  --ink: #1f2328;
  --ink-strong: #11161b;
  --muted: #59636e;
  --border: #e6e9ec;
  --link: #0b57d0;
  --link-underline: rgba(11, 87, 208, 0.32);
  --code-bg: #f1f3f5;
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; }
body {
  max-width: 60rem;
  margin: 0 auto;
  padding: 2rem 2rem 4rem;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 1.0625rem;
  line-height: 1.78;
  color: var(--ink);
}
html[lang="zh-CN"] body { line-height: 1.88; }
nav.essay-nav {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem 1rem;
  border-bottom: 1px solid var(--border);
  padding-bottom: 0.85rem;
  margin-bottom: 2.5rem;
  font-size: 0.92rem;
  color: var(--muted);
}
nav.essay-nav .nav-links { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; }
nav.essay-nav a { color: var(--muted); text-decoration: none; }
nav.essay-nav a:hover { color: var(--ink-strong); text-decoration: underline; text-underline-offset: 0.2em; }
nav.essay-nav strong { color: var(--ink-strong); font-weight: 600; }
nav.essay-nav .nav-sep { color: #c4ccd4; user-select: none; }
nav.essay-nav .nav-lang {
  padding: 0.18rem 0.65rem;
  border: 1px solid #d5dce2;
  border-radius: 999px;
  font-size: 0.84rem;
  color: var(--ink);
  background: var(--surface);
}
nav.essay-nav .nav-lang:hover { border-color: #9aa5b1; text-decoration: none; background: #f6f8fa; }
header.essay-header {
  padding-bottom: 1.5rem;
  margin-bottom: 2rem;
  border-bottom: 1px solid var(--border);
}
header.essay-header h1 {
  margin: 0 0 0.75rem;
  font-size: 2.05rem;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.025em;
  color: var(--ink-strong);
}
html[lang="zh-CN"] header.essay-header h1 { letter-spacing: -0.01em; }
.essay-meta {
  font-size: 0.9rem;
  color: var(--muted);
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
main p { margin: 1.25rem 0; }
main h2 {
  margin: 2.75rem 0 1rem;
  font-size: 1.375rem;
  font-weight: 650;
  line-height: 1.35;
  letter-spacing: -0.015em;
  color: var(--ink-strong);
}
main h3 {
  margin: 2rem 0 0.75rem;
  font-size: 1.125rem;
  font-weight: 600;
  color: var(--ink-strong);
}
main a {
  color: var(--link);
  text-decoration: underline;
  text-decoration-color: var(--link-underline);
  text-underline-offset: 0.2em;
  text-decoration-thickness: 1px;
}
main a:hover { text-decoration-color: var(--link); }
main code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.86em;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0.1em 0.36em;
}
main pre {
  background: #f5f7f9;
  border: 1px solid var(--border);
  padding: 1rem 1.15rem;
  overflow-x: auto;
  border-radius: 8px;
}
main pre code { background: none; border: none; padding: 0; font-size: 0.9em; }
figure.essay-figure {
  margin: 2.25rem 0;
  padding: 0;
}
figure.essay-figure img {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 0 auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 2px 12px rgba(17, 22, 27, 0.04);
}
figure.essay-figure figcaption {
  margin-top: 0.7rem;
  text-align: center;
  font-size: 0.875rem;
  line-height: 1.5;
  color: var(--muted);
}
.essay-list { list-style: none; padding: 0; margin: 1.5rem 0 0; }
.essay-list li {
  padding: 1.6rem 0;
  border-bottom: 1px solid var(--border);
}
.essay-list li:last-child { border-bottom: none; }
.essay-list h2 { margin: 0 0 0.5rem; font-size: 1.32rem; }
.essay-list h2 a { text-decoration: none; color: var(--ink-strong); }
.essay-list h2 a:hover { color: var(--link); text-decoration: underline; text-underline-offset: 0.18em; }
.essay-list p { margin: 0 0 0.65rem; color: #424a53; font-size: 0.98rem; line-height: 1.68; }
footer {
  margin-top: 3.5rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--border);
  font-size: 0.875rem;
  color: var(--muted);
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
}
footer a { color: var(--muted); text-decoration: none; }
footer a:hover { color: var(--ink-strong); text-decoration: underline; text-underline-offset: 0.2em; }
@media (max-width: 640px) {
  body { padding: 1.25rem 1.15rem 3rem; font-size: 1rem; }
  header.essay-header h1 { font-size: 1.65rem; }
  main h2 { font-size: 1.25rem; margin-top: 2.25rem; }
}
`.trim();

function buildNav(currentSlug) {
  const items = [
    { href: `${BASE_PATH}/`, label: 'Home', slug: '__home__' },
    { href: `${BASE_PATH}/essays/`, label: 'Essays', slug: '__essays__' },
    { href: `${BASE_PATH}/docs/`, label: 'Docs', slug: null },
    ...docs.map(d => ({ href: `${BASE_PATH}/docs/${d.slug}/`, label: d.title, slug: d.slug })),
  ];
  return items.map(item => {
    if (item.slug === currentSlug) {
      return `<strong aria-current="page">${escapeHtml(item.label)}</strong>`;
    }
    return `<a href="${item.href}">${escapeHtml(item.label)}</a>`;
  }).join(' · ');
}

function buildPage(slug, title, description, htmlContent) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${BASE_URL}/docs/${slug}/">
  <link rel="alternate" type="text/markdown" href="${BASE_URL}/docs/${slug}.md">
  <title>${escapeHtml(title)} — Session Watcher Docs</title>
  <style>${NAV_STYLE}</style>
  <link rel="stylesheet" href="${BASE_PATH}/assets/katex/katex.min.css">
</head>
<body>
  <nav>${buildNav(slug)}</nav>
  <main>${htmlContent}</main>
  <footer>
    <a href="https://github.com/nomadop/session-watcher/blob/main/site/docs/${slug}.md">View source</a>
  </footer>
</body>
</html>`;
}

for (const page of docs) {
  headingSlugger.reset();
  const md = sources.get(page.slug);
  const htmlContent = marked.parse(md);
  const html = buildPage(page.slug, page.title, page.description, htmlContent);
  const pageDir = join(docsOut, page.slug);
  mkdirSync(pageDir, { recursive: true });
  writeFileSync(join(pageDir, 'index.html'), html);
}

function essayPathPrefix(lang) {
  return lang === 'zh' ? `${BASE_PATH}/essays/zh` : `${BASE_PATH}/essays`;
}

function essayUrlPrefix(lang) {
  return lang === 'zh' ? `${BASE_URL}/essays/zh` : `${BASE_URL}/essays`;
}

function estimateReadingMinutes(md, lang) {
  const plain = md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#`*_>]/g, ' ');
  if (lang === 'zh') {
    const cjk = (plain.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (plain.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    return Math.max(1, Math.ceil((cjk + latin) / 380));
  }
  const words = (plain.match(/\S+/g) || []).length;
  return Math.max(1, Math.ceil(words / 220));
}

function formatEssayHtml(htmlContent, date, minutes, lang) {
  const isZh = lang === 'zh';
  const readLabel = isZh ? `约 ${minutes} 分钟阅读` : `${minutes} min read`;
  const withMasthead = htmlContent.replace(
    /^<h1([^>]*)>([\s\S]*?)<\/h1>\n?/,
    (_, attrs, titleHtml) =>
      `<header class="essay-header"><h1${attrs}>${titleHtml}</h1><div class="essay-meta"><time datetime="${escapeHtml(date)}">${escapeHtml(date)}</time><span>·</span><span>${escapeHtml(readLabel)}</span></div></header>\n`
  );
  return withMasthead.replace(
    /<p><img src="([^"]+)" alt="([^"]*)"><\/p>/g,
    (_, src, alt) =>
      `<figure class="essay-figure"><img src="${src}" alt="${alt}">${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`
  );
}

function buildEssayNav(lang, currentSlug) {
  const isZh = lang === 'zh';
  const indexHref = `${essayPathPrefix(lang)}/`;
  const otherLang = isZh ? 'en' : 'zh';
  const otherHref = currentSlug
    ? `${essayPathPrefix(otherLang)}/${currentSlug}/`
    : `${essayPathPrefix(otherLang)}/`;
  const otherLabel = isZh ? 'English' : '中文';
  const sep = '<span class="nav-sep" aria-hidden="true">·</span>';

  const leftItems = [
    `<a href="${BASE_PATH}/">${isZh ? '首页' : 'Home'}</a>`,
    currentSlug === null
      ? `<strong aria-current="page">${isZh ? '随笔' : 'Essays'}</strong>`
      : `<a href="${indexHref}">${isZh ? '随笔' : 'Essays'}</a>`,
    `<a href="${BASE_PATH}/docs/">${isZh ? '文档' : 'Docs'}</a>`,
  ].join(sep);

  return `<nav class="essay-nav"><div class="nav-links">${leftItems}</div><a class="nav-lang" href="${otherHref}">${otherLabel}</a></nav>`;
}

function buildEssayMeta({ title, description, canonical, enUrl, zhUrl, mdUrl, ogType, ogImage, lang }) {
  const twitterCard = ogImage ? 'summary_large_image' : 'summary';
  const ogLocale = lang === 'zh' ? 'zh_CN' : 'en_US';
  const lines = [
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<link rel="canonical" href="${canonical}">`,
    `<link rel="alternate" hreflang="en" href="${enUrl}">`,
    `<link rel="alternate" hreflang="zh-Hans" href="${zhUrl}">`,
  ];
  if (mdUrl) {
    lines.push(`<link rel="alternate" type="text/markdown" href="${mdUrl}">`);
  }
  lines.push(
    `<meta property="og:type" content="${ogType}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${canonical}">`,
    `<meta property="og:locale" content="${ogLocale}">`,
  );
  if (ogImage) {
    lines.push(`<meta property="og:image" content="${escapeHtml(ogImage)}">`);
  }
  lines.push(
    `<meta name="twitter:card" content="${twitterCard}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
  );
  if (ogImage) {
    lines.push(`<meta name="twitter:image" content="${escapeHtml(ogImage)}">`);
  }
  return lines.join('\n  ');
}

function buildEssayPage(essay, lang, htmlContent) {
  const isZh = lang === 'zh';
  const meta = essay[lang];
  const htmlLang = isZh ? 'zh-CN' : 'en';
  const enUrl = `${essayUrlPrefix('en')}/${essay.slug}/`;
  const zhUrl = `${essayUrlPrefix('zh')}/${essay.slug}/`;
  const canonical = isZh ? zhUrl : enUrl;
  const mdUrl = `${essayUrlPrefix(lang)}/${essay.slug}.md`;
  const titleSuffix = isZh ? 'Session Watcher 随笔' : 'Session Watcher Essays';

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${buildEssayMeta({
    title: meta.title,
    description: meta.description,
    canonical,
    enUrl,
    zhUrl,
    mdUrl,
    ogType: 'article',
    ogImage: essay.ogImage,
    lang,
  })}
  <title>${escapeHtml(meta.title)} — ${titleSuffix}</title>
  <style>${ESSAY_STYLE}</style>
</head>
<body>
  ${buildEssayNav(lang, essay.slug)}
  <main>${htmlContent}</main>
  <footer>
    <a href="https://github.com/nomadop/session-watcher/blob/main/site/essays/${essay.slug}.${lang}.md">${isZh ? '查看源码' : 'View source'}</a>
    <span>·</span>
    <a href="${essayPathPrefix(lang)}/">${isZh ? '全部随笔' : 'All essays'}</a>
    <span>·</span>
    <a href="https://github.com/nomadop/session-watcher">GitHub</a>
  </footer>
</body>
</html>`;
}

for (const essay of essays) {
  for (const lang of ['en', 'zh']) {
    headingSlugger.reset();
    const md = essaySources[lang].get(essay.slug);
    const minutes = estimateReadingMinutes(md, lang);
    const htmlContent = formatEssayHtml(marked.parse(md), essay.date, minutes, lang);
    const html = buildEssayPage(essay, lang, htmlContent);
    const baseDir = lang === 'zh' ? essaysZhOut : essaysOut;
    const pageDir = join(baseDir, essay.slug);
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, 'index.html'), html);
  }
}

function buildEssayIndex(lang) {
  const isZh = lang === 'zh';
  const htmlLang = isZh ? 'zh-CN' : 'en';
  const enUrl = `${essayUrlPrefix('en')}/`;
  const zhUrl = `${essayUrlPrefix('zh')}/`;
  const canonical = isZh ? zhUrl : enUrl;
  const title = isZh ? '随笔' : 'Essays';
  const description = isZh
    ? '关于带 prompt cache 的长会话成本规律、可达状态与上下文交接设计的工程随笔。'
    : 'Engineering essays on prompt-cached context economics, reachable state, and multi-hop session handoffs.';

  const listItems = essays.map(essay => {
    const meta = essay[lang];
    const href = `${essayPathPrefix(lang)}/${essay.slug}/`;
    const minutes = estimateReadingMinutes(essaySources[lang].get(essay.slug), lang);
    const readLabel = isZh ? `约 ${minutes} 分钟阅读` : `${minutes} min read`;
    return `<li>
      <h2><a href="${href}">${escapeHtml(meta.title)}</a></h2>
      <p>${escapeHtml(meta.description)}</p>
      <div class="essay-meta"><time datetime="${escapeHtml(essay.date)}">${escapeHtml(essay.date)}</time><span>·</span><span>${escapeHtml(readLabel)}</span></div>
    </li>`;
  }).join('\n    ');

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${buildEssayMeta({
    title: `${title} — Session Watcher`,
    description,
    canonical,
    enUrl,
    zhUrl,
    ogType: 'website',
    lang,
  })}
  <title>${title} — Session Watcher</title>
  <style>${ESSAY_STYLE}</style>
</head>
<body>
  ${buildEssayNav(lang, null)}
  <main>
    <header class="essay-header">
      <h1>${isZh ? '工程随笔' : 'Essays'}</h1>
      <p style="margin: 0; color: var(--muted);">${escapeHtml(description)}</p>
    </header>
    <ul class="essay-list">
    ${listItems}
    </ul>
  </main>
  <footer>
    <a href="${BASE_PATH}/">${isZh ? 'Session Watcher 首页' : 'Session Watcher Home'}</a>
    <span>·</span>
    <a href="${BASE_PATH}/docs/">${isZh ? '文档' : 'Documentation'}</a>
    <span>·</span>
    <a href="https://github.com/nomadop/session-watcher">GitHub</a>
  </footer>
</body>
</html>`;
}

writeFileSync(join(essaysOut, 'index.html'), buildEssayIndex('en'));
writeFileSync(join(essaysZhOut, 'index.html'), buildEssayIndex('zh'));

// --- Step 7: Generate docs landing page (structured index) ---
function extractHeadings(md) {
  const headings = [];
  for (const line of md.split('\n')) {
    const m = line.match(/^(#{2,3})\s+(.+)/);
    if (m) headings.push({ level: m[1].length, text: m[2].replace(/[*`]/g, '') });
  }
  return headings;
}

const landingItems = docs.map(d => {
  const md = sources.get(d.slug);
  const headings = extractHeadings(md);
  const landingSlugger = new GithubSlugger();
  const sectionLinks = headings
    .filter(h => h.level === 2)
    .map(h => {
      const subsections = headings.filter(s => s.level === 3 && headings.indexOf(s) > headings.indexOf(h) &&
        (headings.findIndex((n, i) => i > headings.indexOf(h) && n.level === 2) === -1 ||
         headings.indexOf(s) < headings.findIndex((n, i) => i > headings.indexOf(h) && n.level === 2)));
      let li = `<li><a href="${BASE_PATH}/docs/${d.slug}/#${landingSlugger.slug(h.text)}">${escapeHtml(h.text)}</a>`;
      if (subsections.length > 0) {
        li += `<ul>${subsections.map(s => `<li><a href="${BASE_PATH}/docs/${d.slug}/#${landingSlugger.slug(s.text)}">${escapeHtml(s.text)}</a></li>`).join('')}</ul>`;
      }
      li += '</li>';
      return li;
    }).join('\n      ');
  return `<h2><a href="${BASE_PATH}/docs/${d.slug}/">${escapeHtml(d.title)}</a></h2>\n    <ul>\n      ${sectionLinks}\n    </ul>`;
}).join('\n    ');

const landingHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Session Watcher documentation index">
  <link rel="canonical" href="${BASE_URL}/docs/">
  <title>Documentation — Session Watcher</title>
  <style>${NAV_STYLE}</style>
</head>
<body>
  <nav>${buildNav(null)}</nav>
  <main>
    <h1>Session Watcher Documentation</h1>
    <p>Session Watcher observes the cost curve of a Claude Code or DeepSeek Harness session and helps you decide when to hand off.</p>
    ${landingItems}
  </main>
</body>
</html>`;
writeFileSync(join(docsOut, 'index.html'), landingHtml);

// --- Step 8: Generate llms.txt ---
const preamble = readFileSync(join(SITE_DOCS, 'llms-preamble.md'), 'utf8');
const llmsLinks = docs.map(d =>
  `- [${d.title}](${BASE_URL}/docs/${d.slug}.md): ${d.description}`
).join('\n');
const llmsEssayLinks = essays.map(e =>
  `- [${e.en.title}](${BASE_URL}/essays/${e.slug}.md): ${e.en.description}`
).join('\n');
const llmsTxt = `${preamble.trim()}

## Documentation

${llmsLinks}

## Essays

${llmsEssayLinks}

## Project

- [Repository](https://github.com/nomadop/session-watcher): Source code, issues, releases.
- [npm Package](https://www.npmjs.com/package/@nomadop/session-watcher): Published package.
- [Paper](https://doi.org/10.5281/zenodo.21236704): Cost-model derivation and empirical motivation.

## Optional

- [Complete Documentation](${BASE_URL}/llms-full.txt): All public documentation concatenated into one context file.
`;
writeFileSync(join(OUT, 'llms.txt'), llmsTxt);

// --- Step 9: Generate llms-full.txt ---
function demoteHeadings(content, manifestTitle) {
  // Remove H1 line, replace with H2 from manifest title
  const withoutH1 = content.replace(/^# .+\n*/, '');
  // Demote all remaining headings by one level
  const demoted = withoutH1.replace(/^(#{2,5}) /gm, (_, hashes) => '#' + hashes + ' ');
  return `## ${manifestTitle}\n\n${demoted.trim()}`;
}

const fullSections = docs.map(d => demoteHeadings(sources.get(d.slug), d.title));
const llmsFullTxt = `${preamble.trim()}

---

${fullSections.join('\n\n---\n\n')}
`;
writeFileSync(join(OUT, 'llms-full.txt'), llmsFullTxt);

// --- Step 10: Output validation ---
const errors = [];

// All expected files exist
const expectedFiles = [
  'index.html', 'llms.txt', 'llms-full.txt',
  'docs/index.html',
  'essays/index.html',
  'essays/zh/index.html',
  'assets/katex/katex.min.css',
  ...docs.flatMap(d => [`docs/${d.slug}.md`, `docs/${d.slug}/index.html`]),
  ...essays.flatMap(e => [
    `essays/${e.slug}.md`,
    `essays/${e.slug}/index.html`,
    `essays/zh/${e.slug}.md`,
    `essays/zh/${e.slug}/index.html`,
  ]),
];
for (const f of expectedFiles) {
  if (!existsSync(join(OUT, f))) errors.push(`Missing: .pages/${f}`);
}
// KaTeX fonts directory must exist
if (!existsSync(join(OUT, 'assets', 'katex', 'fonts'))) {
  errors.push('Missing: .pages/assets/katex/fonts/');
}

// llms.txt contains expected link count
const llmsContent = readFileSync(join(OUT, 'llms.txt'), 'utf8');
const linkCount = (llmsContent.match(/^\- \[/gm) || []).length;
const expectedLinks = docs.length + essays.length + 4; // docs + essays + 3 project + 1 optional
if (linkCount !== expectedLinks) errors.push(`llms.txt: expected ${expectedLinks} links, found ${linkCount}`);

// llms-full.txt contains expected section headings (one ## per manifest page)
const fullContent = readFileSync(join(OUT, 'llms-full.txt'), 'utf8');
const sectionHeadings = docs.filter(d => new RegExp(`^## ${d.title}$`, 'm').test(fullContent));
if (sectionHeadings.length !== docs.length) errors.push(`llms-full.txt: expected ${docs.length} section headings, found ${sectionHeadings.length}`);

// Verify internal links & anchors inside generated essay pages
function resolveSiteHtmlPath(rawPath) {
  const clean = rawPath.replace(/^\/+|\/+$/g, '');
  if (!clean) return join(OUT, 'index.html');
  const asIndex = join(OUT, clean, 'index.html');
  if (existsSync(asIndex)) return asIndex;
  const asHtml = join(OUT, `${clean}.html`);
  if (existsSync(asHtml)) return asHtml;
  const asDirect = join(OUT, clean);
  if (existsSync(asDirect)) return asDirect;
  return null;
}

const essayHtmlFiles = [
  'essays/index.html',
  'essays/zh/index.html',
  ...essays.flatMap(e => [`essays/${e.slug}/index.html`, `essays/zh/${e.slug}/index.html`]),
];
for (const relFile of essayHtmlFiles) {
  const html = readFileSync(join(OUT, relFile), 'utf8');
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    const href = m[1];
    let siteRel = null;
    if (href.startsWith(BASE_URL)) {
      siteRel = href.slice(BASE_URL.length);
    } else if (href.startsWith(BASE_PATH)) {
      siteRel = href.slice(BASE_PATH.length);
    }
    if (siteRel === null) continue;
    const [pathPart, fragment] = siteRel.split('#');
    const targetFile = resolveSiteHtmlPath(pathPart);
    if (!targetFile) {
      errors.push(`Broken internal link in ${relFile}: ${href}`);
      continue;
    }
    if (fragment) {
      const decodedFragment = decodeURIComponent(fragment);
      const targetHtml = readFileSync(targetFile, 'utf8');
      if (!targetHtml.includes(`id="${decodedFragment}"`)) {
        errors.push(`Broken internal anchor in ${relFile}: ${href} (missing id="${decodedFragment}")`);
      }
    }
  }
}

if (errors.length) {
  console.error('Output validation failed:');
  errors.forEach(e => console.error(`  ${e}`));
  process.exit(1);
}

console.log(`pages build complete: ${expectedFiles.length} files in .pages/`);
