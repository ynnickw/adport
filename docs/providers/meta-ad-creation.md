# Meta ads and previews

Turn your images, videos and texts into ads with one approval, and see how they look in the feed, in stories and in reels first.

## Create many ads at once

1. **Upload your images and videos.** `meta_upload_image` and `meta_upload_video` put them into the ad account. See [Creative media](../creative-media.md).
2. **Look at a draft.** `meta_preview_ad` shows how an ad would look, without creating anything.
3. **Create the ads** with `meta_create_ads`. The preview shows how many ads you get, with every text and image.
4. **Turn them on** when you are ready. New ads are paused under the default limits.

```prompt
Create Meta ads from my five newest images and these three texts in the ad set I name.
Show me one of them as an Instagram story first. Then show me the preview for all ads.
```

One approval creates up to 50 ads, in up to ten ad sets. Meta allows 50 ads in one ad set, and Adport counts the ones that are already there.

## Choose how images and texts are combined

| `combine` | What you get | Good for |
| --- | --- | --- |
| `separate` | One ad for every image or video with every text | Seeing which combination works |
| `text_options` | One ad per image or video. Meta picks the text for each person | Several texts without many ads |
| `flexible` | One ad with everything. Meta picks the mix | Letting Meta find the best combination |

- **Text options:** up to five primary texts, five headlines and five descriptions per ad.
- **Flexible ads:** Meta offers them only in sales and app campaigns. They mix primary texts and headlines, but use one description for all.
- **Results:** reports show the numbers per ad. Use `separate` if you want to compare images or texts yourself.

## Set the link, the button and the Page

| Field | What it does |
| --- | --- |
| `link` | Where the ad leads. Leave it out for app ad sets, which use the store link |
| `call_to_action` | The button, such as `SHOP_NOW` or `SIGN_UP` |
| `url_tags` | Added to the link, such as `utm_source=meta` |
| `page_id` | The Facebook Page the ads run under |
| `instagram_user_id` | The Instagram account the ads run under, if you want to name one |

To find the ID of your Page, use `meta_list_pages` with `account_id`. It also lists the Pages your existing ads run under.

## See how an ad looks

`meta_preview_ad` works for an ad, for a creative and for a draft. Meta renders the preview itself, so you see what people will see. You can choose:

- **Facebook:** feed, desktop feed, story, reels, Marketplace, right column
- **Instagram:** feed, story, reels, explore
- **More:** Messenger story, Audience Network

The links open without a login and work for 24 hours. For an existing ad you also get Meta's own link to share.

> [!NOTE]
> Anyone with a preview link can see the ad. Share links to unpublished ads only with people who may see them.

## Technical details

<!-- accordion -->

### What Meta checks in advance

During the preview, Meta checks one complete ad per ad set, and each further image, video and text once. If Meta refuses something, the preview names it with Meta's reason and nothing is created. The check is not repeated when you approve.

### When single ads fail

Ads that Meta created stay. The others are in `details.failed` with Meta's reason. A refused ad does not stop the others. Adport stops when three ads in a row fail for a reason that concerns the next one too, such as a rate limit, missing access or no clear answer, and after three minutes.

### Several ad sets

Each ad uses the same creative in every ad set, so its likes and comments stay together.

### Which Pages you can use

Meta decides which Pages an ad account may advertise for, and refuses others in the check. In Adport Cloud, a Page that you gave Adport access to but did not select for the project is refused as well. See [Meta Page selection](../cloud/meta-page-selection.md).

### Videos

A video needs a preview image. Adport uses the one Meta suggests, or the image you pass as `thumbnail_hash`. A video that Meta is still processing has to finish first.

### Meta references

[Flexible ad format](https://developers.facebook.com/documentation/ads-commerce/marketing-api/creative/flexible-ad-format), [ad previews](https://developers.facebook.com/documentation/ads-commerce/marketing-api/generatepreview) and [asset feed](https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/asset-feed-spec), checked on 23 December 2026.

<!-- /accordion -->
