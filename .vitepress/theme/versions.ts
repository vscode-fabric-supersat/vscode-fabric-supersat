// The versions of the docs, for the version dropdown and the old-version banner.
//
// Each version is a folder at the site root (dev, latest, v0.1, v0.2-beta.1, …), and the root's
// versions.json lists them; scripts/docs-site.mjs writes it:
//   { "latest": "v0.2", "versions": ["v0.2", "v0.1"], "betas": { "v0.3-beta.1": "v0.3.0-beta.1" } }
// "latest" is null until the first release (the latest/ folder is then a copy of dev/); "betas" are
// the open betas (newer than their version's release), folder to tag, newest first.
// Locally (npm run docs:dev) there is no versions.json, and only this version is listed.
import { ref } from 'vue'

export interface Versions {
  latest: string | null
  betas?: Record<string, string>
  versions: string[]
}

export const versions = ref<Versions | null>(null)
let loading: Promise<void> | undefined

/** The site root above the version folders, from the version's base, e.g. /vscode-fabric-supersat/. */
export function siteRoot(base: string): string {
  return base.replace(/[^/]+\/$/, '')
}

export function loadVersions(base: string): Promise<void> {
  loading ??= fetch(siteRoot(base) + 'versions.json')
    .then(r => (r.ok ? r.json() : null))
    .then(v => { versions.value = v })
    .catch(() => {})
  return loading
}

/** This page's path within its version folder, with its #anchor, e.g. user-guide/notebooks#running. */
export function pageInVersion(base: string): string {
  return location.pathname.slice(base.length) + location.hash
}

/** Goes to this page (and #anchor) in another version folder, or to its home page if it has no
 *  such page (a page new since that version). */
export async function goToVersion(base: string, folder: string): Promise<void> {
  const root = siteRoot(base)
  const target = root + folder + '/' + pageInVersion(base)
  const page = target.split('#')[0]
  const exists = await fetch(page.endsWith('/') ? page : page + '.html', { method: 'HEAD' })
    .then(r => r.ok, () => false)
  location.href = exists ? target : root + folder + '/'
}
