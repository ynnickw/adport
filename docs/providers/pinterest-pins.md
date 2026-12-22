# Pinterest Pins and media

Create boards, turn your images and videos into original Pins, and edit or delete Pins that were never promoted.

## Before you start

Boards and Pins need permissions that the normal ads connection does not have. Enable **Pin management** for public content, and **secret Pin management** for secret boards. See [Extra permissions](pinterest.md#extra-permissions).

You also need the matching Pinterest Business Access role. Editing a Pin's text additionally needs Pinterest's beta access, so it may be refused for your app.

## Create an image Pin

1. **Choose a board.** `pinterest_boards` lists the boards of the ad account's owner. You can create one with `pinterest_create_board`.
2. **Provide the image.** Upload a PNG or JPEG to the [media library](../creative-media.md), or give the `file_path` on the command line.
3. **Preview the Pin.** `pinterest_create_image_pin` needs the board ID, its `expected_board_privacy` and `original_content: true`. Public boards also need `confirm_publication: true`.
4. **Approve it.** This creates the Pin, not an ad. To advertise it, [create an ad](pinterest-campaign-setup.md#build-a-campaign).

> [!WARNING]
> Creating a Pin on a public board publishes it on Pinterest.

## Create a video Pin

1. **Upload the video** with `pinterest_upload_video` and approve it.
2. **Wait for processing.** `pinterest_get_media_upload` shows the status. Only `succeeded` videos can be used. Pinterest can still reject the codec or the length.
3. **Create the Pin** with `pinterest_create_video_pin`. Choose the second of the video to use as the cover image.

Video uploads only work if the person who connected Pinterest also owns the ad account. They need `user_accounts:read`, which is part of Pin management.

## Manage boards and Pins

| Tool | What it does |
| --- | --- |
| `pinterest_boards`, `pinterest_get_board` | Lists boards, or reads one with its name, description, visibility and counts |
| `pinterest_pins`, `pinterest_get_pin` | Shows Pins with text and media, optionally for one board |
| `pinterest_create_board` | Creates a board, `SECRET` by default |
| `pinterest_update_board` | Changes a board's name or description |
| `pinterest_delete_empty_board` | Permanently deletes an empty secret board |
| `pinterest_update_pin` | Changes title, description, alternative text or link |
| `pinterest_delete_pin` | Permanently deletes a Pin |

- **Board visibility:** `PUBLIC` needs `confirm_publication`. `PROTECTED` creates an ad-only board that Pinterest names. It is not a secret board.
- **Other people's boards:** boards where you only collaborate are listed, but cannot be changed.
- **Promoted Pins** cannot be edited or deleted here. The same applies if Adport cannot tell whether a Pin was promoted or who owns it. Create a new Pin instead.
- **To clear a field,** send `null`. Fields you leave out stay.
- **Shared content:** an edit can also change how the Pin already appears elsewhere on Pinterest.

## Technical details

<!-- accordion -->

### Permissions

Public content uses `boards:read`, `boards:write`, `pins:read` and `pins:write`. Secret content also needs `boards:read_secret`, `boards:write_secret`, `pins:read_secret` and `pins:write_secret`. The public permissions do not open private content, so creating a default `SECRET` board needs the secret permission.

### Uploads

Files are identified by their SHA-256 checksum, so the approved file is the one that is sent. Images go to Pinterest as `image_base64`. Videos use Pinterest's signed upload, which never receives your access token.

Pinterest's `/media` library belongs to the signed-in user, not to an ad account. That is why Adport rejects accounts with a different owner. A failed or unclear upload is not repeated, and Adport keeps any ID Pinterest returned. Pinterest offers no way to delete an uploaded video in this API.

### Delete an empty board

`pinterest_delete_empty_board` only accepts a `SECRET` board that is not ad-only, has no Pins, sections, collaborators or followers, and matches the state you read. It needs `confirm_permanent_deletion: true`.

Adport repeats these checks right before deleting. Pinterest has no lock, so stop other people from adding Pins during the deletion. Your files in the media library stay.

### Changes made by others

Board and Pin edits compare the current text, owner and visibility with the state you read, and for Pins also whether they were promoted. If something differs, read it again. New counts on a board do not block a text edit. Pinterest has no lock for the last moment before a change.

For ad-only boards you can only edit the description, because Pinterest controls the name.

### What was tested

The tools follow Pinterest's [OpenAPI](https://github.com/pinterest/api-description/tree/main/v5) (5.28.0) and have contract and policy tests. Those tests do not prove your permissions, live creation of Pins or successful media processing.

<!-- /accordion -->
