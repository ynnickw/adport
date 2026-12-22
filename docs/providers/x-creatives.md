# X Ads creative and media

Write draft posts, build website and app cards, and upload images and videos for your X ads. Nothing on this page publishes a post.

## Choose what to make

| You want to | Use |
| --- | --- |
| Collect copy before you publish | [Draft posts](#write-draft-posts) |
| Add a button, a link or a carousel | [Cards](#build-cards) |
| Bring your own image or video | [Uploads](#upload-media) |
| Publish and promote a post | [Published posts](x-posts.md) |

## Write draft posts

A draft is meant for ads only. It is not published and not linked to an ad. Adport cannot turn a draft into a post, so [publish the final text as a new post](x-posts.md).

| Tool | What it does |
| --- | --- |
| `x_draft_tweets`, `x_get_draft_tweet` | Shows drafts with their text, images and videos |
| `x_promotable_users` | Lists the X profiles you can write for |
| `x_authenticated_user_access` | Shows what your own X user may do |
| `x_create_draft_tweet` | Creates a draft |
| `x_update_draft_tweet` | Changes the parts you supply |
| `x_delete_draft_tweet` | Deletes the draft for good |

- **Author:** the profile needs `FULL` access for ads, and you must be that profile or have the `TWEET_COMPOSER` permission.
- **Media** must be ready and belong to the ad account.
- **To remove an attachment,** send an empty media list or set the card to `null`.
- **Text length** is checked by X when you approve, not in the preview.

## Build cards

A card adds an image or video with a link or button to a post.

| Tool | What it does |
| --- | --- |
| `x_cards` | Lists cards with previews. You can include older card types |
| `x_get_card` | Reads one card by its number |
| `x_get_cards` | Finds cards by their exact address |
| `x_create_card` | Creates a card |
| `x_update_card` | Changes a card |
| `x_delete_card` | Deletes a card |

You can create website cards, app cards and carousels. A carousel has two to six images or videos and can lead to one page or to a different page per slide. App cards need a country and at least one app store ID. Cards for lead forms and groups of buttons are not covered.

> [!WARNING]
> A change or deletion affects every post and ad that uses the card. Adport asks you to confirm this. There is no known way to restore a deleted card.

- **Layout:** if you supply new slides or components, they replace the old layout.
- **Text and link changes** keep the layout. For a carousel with several pages, name the slide with `slide_index`, starting at 0.
- **Deleting a card** does not pause its ads.

## Upload media

1. **Upload the file** with `x_upload_media`. In Adport Cloud, it comes from the [media library](../creative-media.md).
2. **Check the processing** with `x_media_upload_status` and the receipt you got.
3. **Add it to the library** with `x_register_uploaded_media` once it is ready. This is a separate approval.

| File | Limit |
| --- | --- |
| Image | 5 MiB |
| GIF | 15 MiB |
| Video | 50 MiB |

X can have extra limits for length and account. The receipt works for 24 hours at most, or until X's own upload expires.

## Manage the media library

| Tool | What it does |
| --- | --- |
| `x_media_library`, `x_get_media_library_item` | Shows library entries with previews |
| `x_update_media_library` | Changes the details you supply, such as the name or a video's cover image |
| `x_delete_media_library_item` | Removes an entry from the library |

Removing an entry does not pause ads. Existing posts and ads can keep the media.

## Technical details

<!-- accordion -->

### Card checks

`x_update_card` and `x_delete_card` need the card's current configuration hash and `acknowledge_shared_creative_effects: true`. After a change, Adport reads the card again. If the result is unclear, it returns the known IDs and does not try again. A card with parts Adport does not support can be read, but its text cannot be changed with the short fields.

### Previews

A list loads up to 100 different images or videos. If one cannot be loaded, the draft or card stays visible, and drafts show a warning. X can return more cards than requested, and Adport keeps them all.

### Upload safety

- **The file is fixed:** the preview shows its SHA-256, type, size and author. All are checked again when you approve.
- **File source:** on your machine, use an absolute path. Adport Cloud rejects file paths.
- **The receipt** is tied to the account, author, file and connection. Another connection cannot use it.
- **Registering** is rejected for uploads that are pending, incomplete, expired, already registered or from another account.
- **Failed uploads** can stay at X until they expire. Deleting a library entry does not claim to remove the file from X.

Uploads use X API v2 with OAuth 1.0a and parts of 1 MiB.

### What was tested

| Area | Result |
| --- | --- |
| Drafts | On 2026-11-03, a text draft was created, read, edited, renamed and deleted live. It was never published. Drafts with media are not confirmed live |
| Media library | Reading and previews worked live on 2026-11-03. Changes and deletion are not confirmed |
| Uploads | The first live attempt timed out without an upload ID. Uploading and registering are not confirmed live |
| Cards | Checked against X's documentation on 2026-11-05 with example data |

### X references

[Creatives](https://github.com/xdevplatform/docs/blob/a9226e1066661622a1e4f9528888927cb3d31c2a/x-ads-api/creatives/reference.mdx), [chunked media upload](https://docs.x.com/x-api/media/quickstart/media-upload-chunked) and the [v2 API description](https://github.com/xdevplatform/docs/blob/2f701ee04b362fffcc1dfee042b11b64ab884fda/openapi.json).

<!-- /accordion -->
