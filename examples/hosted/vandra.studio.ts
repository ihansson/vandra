// The Studio for this project, as `vandra dev`, `vandra start`, `vandra build` and src/app.ts load it.
import { tokenStudio } from '@vandra/auth-token/studio'
import { i18nStudio } from '@vandra/i18n/studio'
import { releasesStudio } from '@vandra/releases/studio'
import { defineStudio } from '@vandra/studio'
import { schema } from './schema.ts'

export default defineStudio({ plugins: [i18nStudio({ schema }), tokenStudio(), releasesStudio()] })
