# Documentation site

Builds the Markdown guides in this repository into a static site with search. There is no framework: `build.mjs` writes [Vercel Build Output](https://vercel.com/docs/build-output-api) to `.vercel/output`.

- `navigation.mjs` lists every published page in reading order, grouped into the areas at the top of the site. A guide that is not listed stays on GitHub.
- `markdown.mjs` turns Markdown into HTML, including tabs, collapsed sections, cards, callouts and steps. The build fails when a link points to a heading that does not exist.
- `style.mjs` holds the writing rules that keep pages easy to scan. The tests run it on every page. Check single files with `node apps/docs/style.mjs <files>`.
- `assets/` holds the stylesheet and the script for search, menu and copy buttons.

```sh
pnpm --filter @adport/docs build
pnpm --filter @adport/docs test
```

`DOCS_ORIGIN` sets the address in canonical links and the sitemap. It defaults to `https://docs.adport.dev`.

To deploy by hand, link this folder to the Vercel project once, then build and upload:

```sh
vercel link
pnpm build
vercel deploy --prebuilt --prod
```

When you rename or remove a page, add a redirect from the old address in `build.mjs`.

[Write documentation pages](../../docs/maintainers/writing-docs.md) explains the shape of a page and the blocks you can use.
