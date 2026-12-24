import { createClient } from '@vandracms/client'
import config from '../vandra.config'

/**
 * An example of reading content from code, with types inferred from
 * schema.ts. Run it with `node scripts/pages.ts` (Node 24) or `npx tsx scripts/pages.ts`.
 */
const vandra = createClient({ config })

const pages = await vandra.from('page').select({ _id: true, title: true }).orderBy('title')
for (const page of pages) console.log(`${page._id}: ${page.title}`)

await vandra.close()
