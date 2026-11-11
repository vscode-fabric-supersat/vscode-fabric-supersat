// The site's theme: VitePress's default theme, with the version dropdown's items (VersionList,
// used by the nav in config.mts), the old-version banner and a few style changes (custom.css).
import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import type { Theme } from 'vitepress'
import VersionList from './VersionList.vue'
import OldVersionBanner from './OldVersionBanner.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'layout-top': () => h(OldVersionBanner) }),
  enhanceApp({ app }) {
    app.component('VersionList', VersionList)
  },
} satisfies Theme
