// A project's Studio config, as `vandra dev` and `vandra build` read it.
import { defineStudio, defineStudioPlugin, type SlotOverride } from '@vandra/studio'
import { Stats } from './studio/Stats.js'
import { WordCount } from './studio/WordCount.js'

/** A plugin's slot override: wraps the Studio's own shell. */
const Shell: SlotOverride<'Shell'> = ({ Default, ...props }) => (
  <div data-testid="plugin-shell">
    <Default {...props} />
  </div>
)

const notes = defineStudioPlugin({
  name: 'notes',
  views: { 'word-count': WordCount },
  tools: { stats: { title: 'Stats', component: Stats } },
  components: { Shell },
})

export default defineStudio({
  plugins: [notes],
  theme: { brand: { name: 'Acme' }, light: { bg: '#fdf6e3' } },
})
