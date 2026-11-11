<!-- The version dropdown's items. Each goes to the same page (and #anchor) in that version, or to
     its home page if it has no such page. Buttons, not links: VitePress's router handles a link's
     click first and would clear the #anchor. -->
<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useData } from 'vitepress'
import { versions, loadVersions, pageInVersion, siteRoot } from './versions'

const { site } = useData()
const base = site.value.base
onMounted(() => loadVersions(base))

const items = computed(() => {
  const v = versions.value
  if (!v) return []
  const list = v.latest ? [{ text: `Latest (${v.latest})`, folder: 'latest' }] : []
  for (const [folder, tag] of Object.entries(v.betas ?? {})) list.push({ text: `Beta (${tag})`, folder })
  for (const folder of v.versions) list.push({ text: folder, folder })
  list.push({ text: 'dev (unreleased)', folder: 'dev' })
  return list
})

async function go(folder: string) {
  const root = siteRoot(base)
  const target = root + folder + '/' + pageInVersion(base)
  const page = target.split('#')[0]
  const exists = await fetch(page.endsWith('/') ? page : page + '.html', { method: 'HEAD' })
    .then(r => r.ok, () => false)
  location.href = exists ? target : root + folder + '/'
}
</script>

<template>
  <div class="version-list">
    <button v-for="i in items" :key="i.folder" type="button" @click="go(i.folder)">{{ i.text }}</button>
    <p v-if="!items.length">Only {{ base.split('/').at(-2) }}, locally</p>
  </div>
</template>

<style scoped>
.version-list button,
.version-list p {
  display: block;
  width: 100%;
  padding: 0 12px;
  border-radius: 6px;
  line-height: 32px;
  font-size: 14px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  color: var(--vp-c-text-1);
}
.version-list p {
  margin: 0;
  color: var(--vp-c-text-2);
}
.version-list button:hover {
  background-color: var(--vp-c-default-soft);
  color: var(--vp-c-brand-1);
}
</style>
