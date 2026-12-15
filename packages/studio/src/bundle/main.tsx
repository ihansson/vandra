/**
 * The entry of the prebuilt Studio (spec section 08): what `vandra dev` and
 * the server serve as static files when a project has no Studio plugins. A
 * project with a `vandra.studio.ts` gets a bundle of its own with the same
 * start, built by `../build.ts`.
 */
import { bootStudio } from '../boot.js'

bootStudio()
