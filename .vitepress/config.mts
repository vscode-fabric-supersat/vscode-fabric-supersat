// The documentation site (https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/), built
// with VitePress from the same Markdown that GitHub and the Marketplace show: README.md is the home
// page, DEVELOPMENT.md the Development section's first page, docs/<section>/<page>.md the other pages.
// Nothing in the Markdown is written for the site: what the site needs is done here, at build time.
//
// Each version of the docs is built into its own folder by scripts/docs-site.mjs: DOCS_VERSION names
// the folder (dev, latest, v0.1, v0.2-beta.1, …), DOCS_REF is the git ref that links to repo files point at
// (dev, v0.1.0, v0.2.0-beta.1, …) and DOCS_LABEL is the version dropdown's title.
import { defineConfig, type DefaultTheme } from 'vitepress'
import { slug as githubSlug } from 'github-slugger'
import fs from 'node:fs'
import path from 'node:path'

const REPO = 'https://github.com/vscode-fabric-supersat/vscode-fabric-supersat'
const SITE = 'https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/'
const VERSION = process.env.DOCS_VERSION || 'dev'
const REF = process.env.DOCS_REF || 'dev'
const LABEL = process.env.DOCS_LABEL || VERSION
const ROOT = path.resolve(__dirname, '..')

// The repo files that are pages, and their paths on the site (without .html).
function pageOf(repoPath: string): string | undefined {
  if (repoPath === 'README.md') return ''
  if (repoPath === 'DEVELOPMENT.md') return 'development/'
  return /^docs\/(.+)\.md$/.exec(repoPath)?.[1]
}

// VitePress takes every .md under the repo root: leave out all but README.md, DEVELOPMENT.md and
// docs/ (other folders, such as .vscode-test-web/, have Markdown of their own).
const srcExclude = fs.readdirSync(ROOT, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (e.name === 'docs' ? [] : [`${e.name}/**`])
    : e.name.endsWith('.md') && pageOf(e.name) === undefined ? [e.name] : [])

// A link in a page, made right for the site. The Markdown's links are right for GitHub: relative
// links to other .md files and repo files; README.md and DEVELOPMENT.md may also link to this
// site's /latest/ pages. On the site:
// - a link to a page goes to that page in the same version, as a relative link;
// - a link to a repo file that isn't a page (LICENSE, a source file) goes to GitHub, at DOCS_REF;
// - images are left to VitePress, which bundles them; other links are left as they are.
function siteLink(href: string, fromRepoPath: string): string {
  const hashAt = href.indexOf('#')
  const target = hashAt < 0 ? href : href.slice(0, hashAt)
  const hash = hashAt < 0 ? '' : href.slice(hashAt)
  let page: string | undefined
  if (target.startsWith(SITE)) {
    page = target.slice(SITE.length).replace(/^[^/]+\//, '') // drop the version folder
  } else if (target === '' || target.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return href
  } else {
    const repoPath = path.posix.normalize(path.posix.join(path.posix.dirname(fromRepoPath), target))
    page = pageOf(repoPath)
    if (page === undefined) {
      return /\.(png|svg|jpe?g|gif|webp)$/i.test(repoPath) ? href : `${REPO}/blob/${REF}/${repoPath}${hash}`
    }
  }
  const from = pageOf(fromRepoPath)!
  const fromDir = from === '' || from.endsWith('/') ? from : path.posix.dirname(from) + '/'
  let rel = path.posix.relative(fromDir || '.', page || '.')
  if (page === '' || page.endsWith('/')) rel = rel ? rel + '/' : './'
  return (rel.startsWith('.') ? rel : './' + rel) + hash
}

// The page's repo file, from VitePress's (rewritten) file path.
function repoPathOf(envPath: string): string {
  const rel = path.relative(ROOT, envPath).split(path.sep).join('/')
  return rel === 'index.md' ? 'README.md' : rel === 'development/index.md' ? 'DEVELOPMENT.md' : 'docs/' + rel
}

// A sidebar from a list of links in README.md, so the site has no list of its own to keep in step:
// the top-level items of the list under `heading`, which link to docs/<section>/ (or to this site).
function sidebarFrom(heading: string, section: string): DefaultTheme.SidebarItem[] {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  const start = readme.indexOf(`\n${heading}\n`)
  const list = start < 0 ? '' : readme.slice(start + heading.length + 2).split(/\n#{1,6} /)[0]
  const linkRe = new RegExp(`^- \\[([^\\]]+)\\]\\((?:docs/${section}/|${SITE}[^/]+/${section}/)([\\w-]+)(?:\\.md)?\\)`, 'gm')
  const items = [...list.matchAll(linkRe)].map(([, text, page]) => ({ text, link: `/${section}/${page}` }))
  if (items.length === 0) throw new Error(`No ${section} pages listed under "${heading}" in README.md`)
  return items
}

export default defineConfig({
  title: 'Fabric Supersat',
  description: 'Notebook .py files in Git, run .ipynb local/remote, all items synced with your Fabric workspaces, in VS Code.',
  base: `/vscode-fabric-supersat/${VERSION}/`,
  srcExclude,
  rewrites: { 'README.md': 'index.md', 'DEVELOPMENT.md': 'development/index.md', 'docs/:rest*': ':rest*' },
  cleanUrls: true,
  // Render one page at a time, so that a build of the same docs is byte for byte the same: with
  // pages rendered in parallel, the search index lists them in the order they finished, which
  // changes every asset's hash, and each deploy would commit changes to gh-pages for nothing.
  buildConcurrency: 1,
  ignoreDeadLinks: 'localhostLinks', // dead links fail the build; localhost ones are run:web's
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: `/vscode-fabric-supersat/${VERSION}/icon.svg` }]],
  // images/ is the public folder, for the logo and favicon (images/icon.svg); images in pages are
  // bundled from their own paths.
  vite: { publicDir: path.join(ROOT, 'images') },

  // The home page is README.md under a hero, which is set here so that README.md stays as it is.
  transformPageData(page) {
    if (page.relativePath !== 'index.md') return
    page.frontmatter.layout = 'home'
    page.frontmatter.hero = {
      name: 'Fabric Supersat',
      text: 'Microsoft Fabric, source code first',
      tagline: 'Notebook .py files in Git, run .ipynb local/remote, all items synced with your Fabric workspaces, in VS Code.',
      image: { src: '/icon.svg', alt: 'Fabric Supersat' },
      actions: [
        { theme: 'brand', text: 'Get Started', link: '#getting-started' },
        { theme: 'alt', text: 'User Guide', link: '/user-guide/commands' },
        { theme: 'alt', text: 'View on GitHub', link: REPO },
      ],
    }
  },

  markdown: {
    // GitHub's heading IDs, so that #anchor links work the same on GitHub and on the site
    // (VitePress's own differ for headings that start with a digit or have an apostrophe).
    anchor: { slugify: githubSlug },
    config(md) {
      md.core.ruler.push('fabric-supersat-site', state => {
        const tokens = state.tokens
        const from = repoPathOf(state.env.path)
        // Each page's breadcrumb line ("[Fabric Supersat](../../README.md) › …") is for GitHub;
        // the site's nav and sidebar do its job. The home page's H1 is the hero's name.
        if (tokens[0]?.type === 'paragraph_open' && /^\[Fabric Supersat\]\([^)]*\) ›/.test(tokens[1]?.content ?? '')) {
          tokens.splice(0, 3)
        }
        if (from === 'README.md' && tokens[0]?.type === 'heading_open' && tokens[0].tag === 'h1') tokens.splice(0, 3)
        for (const token of tokens) {
          for (const child of token.children ?? []) {
            const href = child.type === 'link_open' ? child.attrGet('href') : null
            if (href) child.attrSet('href', siteLink(href, from))
          }
        }
      })
    },
  },

  themeConfig: {
    logo: '/icon.svg',
    nav: [
      { text: 'User Guide', link: '/user-guide/sign-in', activeMatch: '^/user-guide/' },
      { text: 'Development', link: '/development/', activeMatch: '^/development/' },
      // The items come from the site root's versions.json (.vitepress/theme/VersionList.vue).
      { text: LABEL, items: [{ component: 'VersionList' }] },
    ],
    sidebar: {
      '/user-guide/': [{ text: 'User Guide', items: sidebarFrom('### User Guide', 'user-guide') }],
      '/development/': [{
        text: 'Development',
        items: [{ text: 'Overview', link: '/development/' }, ...sidebarFrom('### Development', 'development')],
      }],
    },
    outline: [2, 3],
    search: { provider: 'local' },
    editLink: { pattern: `${REPO}/edit/dev/:path`, text: 'Edit this page on GitHub' },
    socialLinks: [{ icon: 'github', link: REPO }],
    footer: {
      message: 'Released under the MIT License. An independent community project, not affiliated with Microsoft.',
    },
  },
})
