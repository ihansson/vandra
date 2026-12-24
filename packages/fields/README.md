# @vandracms/fields

Common field types for Vandra: a slug, a colour, a URL and an SEO group, each with an input in the Studio (spec sections 08 and 12, M2).

Each field is a named composition of core fields made with `defineFieldType`. Stores, queries, validation, the client and inferred types see the plain core field (a string, or an object for the SEO group). Only the Studio reads the type name, to choose the input.

## Schema

```ts
// schema.ts
import { defineType, f } from 'vandra'
import { colour, seo, slug, url } from '@vandracms/fields/schema'

export const page = defineType({
  name: 'page',
  fields: {
    title: f.string().required(),
    slug: slug({ source: 'title' }).required().unique(),
    accent: colour({ presets: ['#1f5fd0', '#e4572e'] }),
    website: url(),
    seo: seo(),
  },
})
```

| Builder    | Stored as                                                                     | Type name       | Options                                                                                                                                                                 |
| ---------- | ----------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slug()`   | string, such as `hello-world`                                                 | `fields.slug`   | `source` (sibling field the Studio fills it from), `maxLength` (96), `segments` (allow `docs/getting-started`), `unicode` (letters of any script, such as `привет-мир`) |
| `colour()` | string, `#rrggbb` lowercase                                                   | `fields.colour` | `alpha` (also `#rrggbbaa`), `presets` (swatches in the Studio)                                                                                                          |
| `url()`    | string                                                                        | `fields.url`    | `schemes` (`['https', 'http']`), `relative` (also `/pricing`, `?q`, `#team`)                                                                                            |
| `seo()`    | object: `title`, `description`, `image`, `canonical`, `noIndex`, all optional | `fields.seo`    | `titleLength` (60), `descriptionLength` (160)                                                                                                                           |

Every builder takes `description` and `studio` like any core field, and returns a field you can chain as usual: `.required()`, `.unique()`, `.localized()`, `.describe()`.

The rules are exported as plain functions too, for a frontend or a hook: `slugify(text, { maxLength, segments, unicode })`, `checkSlug`, `checkColour`, `normalizeColour` (`F00` → `#ff0000`) and `checkUrl`.

`@vandracms/fields` and `@vandracms/fields/schema` are the same entry point. Neither loads React or any server code.

## Studio

The one line the Studio needs, in `vandra.studio.ts` or wherever the Studio's config is built:

```ts
import { defineStudio } from '@vandracms/studio'
import { fieldsStudio } from '@vandracms/fields/studio'

export default defineStudio({ plugins: [fieldsStudio()] })
```

`fieldsStudio()` is a `defineStudioPlugin` from core, so `<Studio config={...}>` and `collectInputs` already pick its inputs up. Without it each field falls back to the Studio's input for the core field, which works, just without the help below.

- **Slug:** tidies as you type (lowercase, spaces become hyphens, accents dropped), tidies fully when you leave the input, and has a "Generate from title" button when `source` is set. The source is looked for beside the slug, and under the same locale when the slug is localised per field.
- **Colour:** a colour picker, a hex box that takes `#f00`, `F00` or `#FF0000`, preset swatches, and an opacity slider with `alpha`.
- **URL:** a hint once you leave the input if the address will not validate, and an Open link for a valid web address.
- **SEO:** the group uses the Studio's own object input. Its title and description (type name `fields.seoText`) get a character count against what search results usually show; the image picker, the canonical URL and the switch are the Studio's and this package's ordinary inputs.

The inputs use the Studio's class names and CSS variables, plus a few `vf-` rules rendered once through React 19's `<style precedence>`.

Try them with `pnpm --filter @vandracms/fields dev` (the Studio on an in-memory store, port 5176).

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md). Where the two differ, the specification is right and this list has a bug.

1. **Type names use the prefix `fields`**: `fields.slug`, `fields.colour`, `fields.url`, `fields.seo`, `fields.seoText`. The package registers no schema plugin, since it adds no document types; nothing stops another plugin reserving `fields` as its prefix.
2. **No server half.** A slug is not generated on the server; `source` is an editing aid in the Studio only. A slug hook can be added later as a server plugin if wanted.
3. **Validation runs through core's custom validators** (`.validate()` with a hand-written Standard Schema object, no Zod). So a bad value is allowed in a draft and refused at publish, like `min` and `max`, and the manifest shows `customValidation: true`, not the rule itself. Agents learn the format from each field's default description.
4. **Slug format:** `[a-z0-9]+` parts joined by single hyphens, Latin letters only. `slugify` maps `ß æ ø œ đ ð þ ł ı &` by hand and drops other accents through Unicode normalisation; text in other scripts gives an empty slug rather than a transliteration. Default maximum 96 characters, cut at a hyphen when that keeps more than half. With `unicode: true` a part is letters and digits of any script instead, stored lowercase and composed (NFC) so two slugs that look alike compare equal. `slugify` then keeps the text as written, accents included, and transliterates nothing. Lengths count characters, not UTF-16 units. A browser shows such a slug as written and sends it percent-encoded, which frameworks decode.
5. **Colour storage:** lowercase `#rrggbb`, and `#rrggbbaa` only with `alpha`. Shorthand and uppercase are accepted by the Studio input but refused by validation, so stored values compare and query exactly. An opaque `#rrggbbff` is stored as `#rrggbb`. No named colours, `rgb()` or other colour spaces.
6. **URL rules:** `https` and `http` by default, checked with `URL.canParse` plus a host for web addresses. `javascript:` and the like are refused unless listed in `schemes`. `relative` allows `/`, `?` and `#` starts but not `//host`. No spaces.
7. **SEO lengths are a guide, not a limit.** The title and description show a count and warn past 60 and 160 characters but publish either way. The group's fields are fixed; options change only the guides. Its share image accepts `image/*`.
8. **SEO has no custom group input** (no search-result preview). The Studio does not export the input for a nested field, so a group input would have to redo the asset picker; the per-field inputs cover the useful part.
9. **The Studio half does not depend on `@vandracms/studio`** (spec 11: nothing depends on the Studio). It redeclares `FieldInputProps` and the field frame; a test checks the props type equals the Studio's, so drift fails `pnpm check`. `@vandracms/studio` is a dev dependency for that test and the harness only. React is an optional peer dependency.
10. **The inputs' words are a catalogue** (`FIELDS_ENGLISH`, keys `fields.*`), passed to the Studio as the plugin's `strings`. The inputs read the `strings` prop the Studio gives custom inputs, and use the English when rendered without one, so the package still needs no `@vandracms/ui`. The slug, colour and URL problems shown under an input come from the field checks shared with the server, and stay in English like the server's validation messages.

## Not built

- A search-result or share preview for the SEO group (see decision 8).
- Server-side slug generation (decision 2).
- Loading `vandra.studio.ts` is the Studio's job; this package only provides the plugin.
