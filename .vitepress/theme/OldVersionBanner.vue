<!-- A banner on the pages of an older release, of a beta and of dev once there is a release,
     linking to the same page in the latest release. -->
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useData } from 'vitepress'
import { versions, loadVersions, pageInVersion, siteRoot } from './versions'

const { site } = useData()
const text = ref('')
const href = ref('')
const latest = ref('')

onMounted(async () => {
  const base = site.value.base
  await loadVersions(base)
  const v = versions.value
  const folder = base.split('/').at(-2) ?? ''
  if (!v?.latest || folder === 'latest' || folder === v.latest) return
  latest.value = v.latest
  text.value = folder === 'dev'
    ? 'You are reading the docs for the unreleased dev branch.'
    : folder.includes('-beta.')
      ? `You are reading the docs for ${v.betas?.[folder] ? `the beta ${v.betas[folder]}` : `an older beta, ${folder}`}.`
      : `You are reading the docs for ${folder}.`
  href.value = siteRoot(base) + 'latest/' + pageInVersion(base)
  // Make room above VitePress's fixed nav bar.
  document.documentElement.style.setProperty('--vp-layout-top-height', '37px')
})
</script>

<template>
  <div v-if="text" class="old-version">
    <span class="why">{{ text }}</span><a :href="href">Go to the latest release ({{ latest }}).</a>
  </div>
</template>

<style scoped>
.old-version {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: var(--vp-z-index-layout-top);
  height: 37px;
  box-sizing: border-box;
  padding: 8px 24px;
  overflow: hidden;
  font-size: 14px;
  line-height: 21px;
  text-align: center;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--vp-c-text-1);
  /* warning-soft is see-through: lay it over the page colour. */
  background: linear-gradient(var(--vp-c-warning-soft), var(--vp-c-warning-soft)), var(--vp-c-bg);
}
.old-version .why {
  margin-right: 0.3em;
}
/* On a phone, only the link fits. */
@media (max-width: 639px) {
  .old-version .why {
    display: none;
  }
}
.old-version a {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
</style>
