// A project's Studio config, as `vandra dev` and `vandra build` read it.
import { defineStudio, defineStudioPlugin, type SlotOverride } from '@vandracms/studio'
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
  commands: {
    'say-hello': { title: 'Say hello', run: ({ notify }) => notify('Hello from notes') },
    'count-words': {
      scope: 'document',
      types: ['note'],
      run: ({ document, notify }) =>
        notify(
          `${
            String(document?.title ?? '')
              .split(/\s+/)
              .filter(Boolean).length
          } words in the title`,
        ),
    },
    broken: {
      title: 'Break on purpose',
      run: async () => {
        throw new Error('it broke')
      },
    },
  },
  components: { Shell },
})

export default defineStudio({
  plugins: [notes],
  theme: { brand: { name: 'Acme' }, light: { bg: '#fdf6e3' } },
})
