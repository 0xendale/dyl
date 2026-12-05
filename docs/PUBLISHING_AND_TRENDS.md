# Publishing shorts and finding story ideas

Sources and platform controls checked on 2026-12-04. Upload, cover selection, labels and comment pinning happen in the platform’s own editor.

## Paste from a video job

Open **Publish** next to a rendered video. The app shows the post for each platform, its counts and its cover. For TikTok and Reels, paste the combined caption. For Shorts, paste the title and the combined description separately. The AI disclosure field may include a note to use the platform’s disclosure setting.

| Platform | Text and disclosure | Choosing a cover |
| --- | --- | --- |
| TikTok | TikTok Direct Post documents a 2,200 UTF-16 caption limit. The kit counts the hook, caption and hashtags together against that reference. TikTok requires labeling realistic AI-generated images, audio and video, and encourages labels for fully generated or significantly edited posts. [Direct Post](https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post) · [AI-generated content](https://support.tiktok.com/en/using-tiktok/creating-videos/ai-generated-content) | On the posting screen, choose **Select cover** and pick a frame. Use a strong frame already in the video. [TikTok Help](https://support.tiktok.com/en/using-tiktok/creating-videos/editing-posting-and-deleting) |
| Instagram Reels | Meta documents 2,200 caption characters in its API. The kit uses five hashtags for manual posting, following Instagram’s December 2025 guidance. Meta uses an **AI info** label and asks for self-disclosure of realistic synthetic video and audio. [Publishing reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media/) · [Instagram Creators hashtag guidance](https://www.threads.com/@creators/post/DSalXGPCWM4) · [Meta labeling policy, updated December 2, 2026](https://about.fb.com/news/2024/04/metas-approach-to-labeling-ai-generated-content-and-manipulated-media/) | Meta documents a separate cover image or a frame offset. Review the crop when choosing the cover in Instagram. The API falls back to the first frame when no cover or offset is set. [Reels cover reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media/) |
| YouTube Shorts | The title has 100 characters and the description 5,000. Hashtags can go in either field. YouTube ignores all hashtags on a video when the total exceeds 60. Use the **AI use** upload setting for realistic synthetic or meaningfully altered content where required. [Upload limits](https://support.google.com/youtube/answer/57407) · [Hashtags](https://support.google.com/youtube/answer/6390658) · [AI use](https://support.google.com/youtube/answer/14328491) | Pick a frame in the YouTube mobile app. YouTube lists separate 9:16 image upload in desktop Studio for verified accounts. Its July 2026 rollout post introduced this for Partner Program creators, so check whether the control is available on the channel. [Mobile frame selection](https://support.google.com/youtube/answer/10343433) · [Desktop Studio Help](https://support.google.com/youtube/answer/72431) · [July 24, 2026 rollout](https://blog.youtube/news-and-events/youtube-studio-custom-thumbnail-updates/) |

[Unverified] TikTok’s manual composer may differ from its Direct Post reference. Instagram’s official hashtag announcement was unavailable during the check, and the API still lists 30. The five-tag indicator follows the reported manual-posting rollout. Verify the composer when posting. [Instagram Help](https://help.instagram.com/351460621611097) · [December 18, 2025 announcement coverage](https://www.socialmediatoday.com/news/instagram-implements-new-limits-on-hashtag-use/808309/)

## Cover brief

1. Open on one recognizable face, subject or transformation at a readable scale. Start the action in the opening frame so it can double as a selectable cover.
2. For the still, use large, high-contrast text with three to five words. At phone grid size, the subject and text should read at a glance. The promise in the image should pay off in the video.
3. Check the full 9:16 frame and the centered 3:4 grid crop. At 1080 × 1920, the crop keeps 1080 × 1440 and trims 240 px at top and bottom. The dotted guide in DYL reserves 13% top, 16% right, 20% bottom and 6% left for interface clearance. These are DYL’s framing guides. Review the platform preview for its actual crop and overlay placement.
4. Record the frame time or still-making prompt, overlay text and reason in the kit. Save the finished still as `poster.jpg` using locally available artwork, footage and tools.

Instagram moved to taller profile tiles in January 2025 and added native 3:4 photo support in May. [Instagram’s grid announcement](https://www.threads.com/@mosseri/post/DFBmsT0SKO6) · [Instagram’s 3:4 photo announcement](https://www.threads.com/@mosseri/post/DKOIbJkRNIb) · [New York City Ferry design standards, April 2026, p. 58](https://images.ferry.nyc/wp-content/uploads/2026/04/30115516/2026-NYCF-Brand-Standards-1.pdf#page=60)

YouTube recommends a legible font, simple composition, an accuracy check and testing with your own audience. Its Shorts team describes the feed as starting with playback, where a viewer can immediately swipe away. A grid cover and a first-frame hook serve different viewing moments. The verified evidence supports readable design and a quick, honest payoff. [YouTube thumbnail and title tips](https://support.google.com/youtube/answer/12340300) · [Shorts product Q&A, April 4, 2024](https://blog.youtube/creator-and-artist-stories/renes-top-five-march-4-2024/) · [Shorts creator discussion, January 28, 2025](https://blog.youtube/creator-and-artist-stories/youtube-shorts-deep-dive/) · [YouTube retention guidance](https://support.google.com/youtube/answer/16559650)

[Inference] A subject close-up and three to five words are practical starting points for DYL’s small previews. The sources do not establish that exact word count, a required font size or a universal reach lift. TikTok’s June 2025 guidance supports early hooks and keeping content clear of controls in ads. Its evidence is for ads, and organic results can differ. Compare swipe-away and retention for your own posts. [TikTok ad creative guidance](https://ads.tiktok.com/resources/help/article/creative-best-practices)

## Kit on disk

Agent video jobs write `post.md` next to `final.mp4` and `poster.jpg`. Use one `dyl-publishing-kit` fenced JSON block.

```dyl-publishing-kit
{
  "version": 1,
  "tiktok": {"title": "The Wind Finally Came", "caption": "A paper kite finds one last gust.", "hashtags": ["#PaperAnimation"]},
  "reels": {"title": "One Last Gust", "caption": "A small kite takes a big chance.", "hashtags": ["#PaperAnimation"]},
  "shorts": {"title": "The Paper Kite’s Last Chance", "caption": "One gust is all it needs.", "hashtags": ["#PaperAnimation"]},
  "aiLabel": "",
  "pinnedComment": "What would you send up on the kite?",
  "cover": {"frameSeconds": 0, "text": "One Last Gust", "reason": "The kite fills the frame as the string snaps taut."}
}
```

Use `framePrompt` instead of `frameSeconds` to describe a still to make. The kit may omit `pinnedComment`. `aiLabel` can be empty when no disclosure applies. Existing free-form `post.md` files, including ones in `social/`, remain readable as text. If there’s no file, **Make a publishing kit** prepares a prompt in the existing film chat. Start, preview and send it there. The reply is a copyable suggestion based on the brief, render settings and any script you choose to share. It stays in the open panel.

## Trend sources

**Story ideas → Browse trends → Load trends** makes a companion request. Each source and selection has a three-hour in-memory cache. Network requests have a five-second budget, send a fixed app User-Agent, and carry no workspace, account or film details. The UI displays titles as text. **Turn into ideas** puts the chosen title into a quoted topic in the existing Story Ideas preview. The title reaches the agent only after the owner presses Send.

| Source | Access and limits | Scope |
| --- | --- | --- |
| Wikimedia Analytics top pageviews | Keyless. Results are CC0 under Wikimedia’s access policy. Rate limits depend on client identity. The policy asks clients to finish one request before sending the next and points to Wikimedia’s changing rate-limit table. The companion requests the latest completed UTC day, tries the previous day on a 404 and honors upstream retry timing when rate-limited. [Endpoint](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/reference/page-views.html#list-most-viewed-pages) · [Access policy](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/documentation/access-policy.html) · [Rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) | English or Vietnamese Wikipedia article views. Measures reading interest. |
| YouTube Data API `videos.list` with `chart=mostPopular` | Optional companion-only `DYL_YOUTUBE_API_KEY` from a Google Cloud project with YouTube Data API v3 enabled. Each list call costs one unit, with a default shared daily quota of 10,000 units. The key goes only to Google’s YouTube Data API and is removed from the environment inherited by companion child processes. [Method](https://developers.google.com/youtube/data/reference/rest/v3/videos/list) · [Quota](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits) · [Developer policies](https://developers.google.com/youtube/terms/developer-policies) | United States or Vietnam. The chart draws from music, movies and gaming and has no Shorts-only filter. [July 2025 chart change](https://developers.google.com/youtube/data/revision_history#july-10-2025) |
| Google Trends Trending Now RSS | Google Help documents RSS export. The current US feed returned HTTP 200 and the old Daily Trends feed returned HTTP 404 on 2026-12-04. [Unverified] A published feed-specific request quota or an automated-use agreement beyond Google’s general terms could not be verified. [Google Trends Help](https://support.google.com/trends/answer/3076011) · [Current RSS feed](https://trends.google.com/trending/rss?geo=US) · [Google Terms](https://policies.google.com/terms) | Search spikes related to news. Left out to keep two documented JSON sources and avoid a separate XML ingestion path. |

Review markers use titles and YouTube’s news category. They can flag obvious stories about politics or tragedies. Unclassified topics can still cover real people or sensitive news. Skip those if they do not fit your film. The panel uses no scraping of TikTok or Instagram and no paid trend routers.
