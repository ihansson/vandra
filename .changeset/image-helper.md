---
"@vandracms/client": minor
"create-vandra": minor
---

`@vandracms/client/image`: shows an asset with the crop and focus point the editor set. `imageFrame` works out the part of the image to keep and the size to show it at; `imgixUrl`, `cloudflareImageUrl`, `nextImage`, `srcSet` and `cssFrame` turn that into an address, Next.js `<Image>` props or CSS, and `vandraImageUrl` into the address of the coming transform route, signed or not. A new entry of the client, so a site that does not import it pays nothing. Adds to the plugin API (the client's `api.md`). The Next.js and Astro starters show the page image framed this way.
