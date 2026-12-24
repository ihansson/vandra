// The Studio for this project, as `vandra dev`, `vandra start`, `vandra build` and src/app.ts load it.
import { tokenStudio } from '@vandracms/auth-token/studio'
import { i18nStudio } from '@vandracms/i18n/studio'
import { releasesStudio } from '@vandracms/releases/studio'
import { defineStudio } from '@vandracms/studio'
import { schema } from './schema.ts'

export default defineStudio({ plugins: [i18nStudio({ schema }), tokenStudio(), releasesStudio()] })
