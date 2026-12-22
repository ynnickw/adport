# Write documentation pages

The pages on [docs.adport.dev](https://docs.adport.dev/) are the Markdown files listed in [`apps/docs/navigation.mjs`](../../apps/docs/navigation.mjs). They must read well on the site and on GitHub.

## Shape of a page

1. `# Title`: a short task or noun, such as "Google Ads targeting".
2. **Summary**: the first paragraph, one or two plain sentences, 35 words at most and without code. The site shows it under the title.
3. **Task first**: what the reader does, in steps. Then what they can read and change. Then limits.
4. **Technical details last**: hashes, readback, API contracts and test status go into a collapsed section at the end.

A platform overview has these sections, in this order: `Connect` (tabs `Adport Cloud` and `Command line`), `Try it` (two or three prompts), `What you can do` (a table), then what to know about reports or limits, then `Technical details`. Cards for the platform's guides are added automatically.

## Break up text

- A paragraph has at most three sentences and covers one point. The tests reject paragraphs over 75 words.
- Three or more tools, fields, options or limits belong in a table. Use the columns `Tool` and `What it does`, and split reading tools from changing tools.
- A sequence is a numbered list. Start each step with a bold action.
- Rules and exceptions are bullets that start with the bold subject.
- Use a heading every two or three paragraphs. Write headings as tasks or plain nouns.

## Blocks

Blocks use Markdown comments, which GitHub hides.

Tabs, for alternatives such as Cloud and the command line. Each heading is a tab:

```md
<!-- tabs -->
### Adport Cloud
...
### Command line
...
<!-- /tabs -->
```

Collapsed sections, for details most readers skip. Each heading is a section:

```md
<!-- accordion -->
### How changes are verified
...
<!-- /accordion -->
```

Cards, for next steps:

```md
<!-- cards -->
- [Approve changes](../approving-changes.md): What is checked before an ad changes.
<!-- /cards -->
```

Callouts, at most two or three on a page:

```md
> [!WARNING]
> Deleting a catalog also deletes its product sets.
```

`NOTE`, `TIP`, `IMPORTANT`, `WARNING` and `CAUTION` work. Use `WARNING` for spend, delivery, data loss and anything that cannot be undone.

Code blocks need a language: `sh`, `json`, `yaml`, or `prompt` for text to send to an assistant.

## Language

- Plain, short English. Say "you" and use active verbs.
- Name the thing: "the campaign's budget", not "the native monetary configuration".
- Keep tool names, field names, limits, error codes and dates exact.
- Do not promise results, and do not describe features that are not live.
- Do not use em dashes.
