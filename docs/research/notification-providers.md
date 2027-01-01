# Which hosted notification providers fit Cadence?

Research for [#17](https://github.com/va2dim/cohort-005-project/issues/17) (map [#16](https://github.com/va2dim/cohort-005-project/issues/16)).
All sources checked **2027-01-01**. Primary sources only: vendor pricing pages and official docs. Cadence is a React Router web app with a Node server and SQLite/Drizzle. We build our own UI, so prebuilt React components don't count. Hosted providers only.

No winner is picked here. The decision happens in a later grilling ticket.

## Criteria

| # | Criterion | Weight |
|---|---|---|
| 1 | Usable free dev tier: limits, expiry, what's gated | must |
| 2 | Headless feed API: list, unread count, mark read/seen/archive | must |
| 3 | Browser Web Push | must |
| 4 | Per-user preferences by category × channel, stored by the provider | must |
| 5 | Realtime feed updates | nice |
| 6 | Email channel | nice |
| 7 | Node server SDK, plus separate dev/prod environments | nice |

## Comparison

✅ = met per primary source · ⚠️ = met with a caveat · ❌ = not met · ? = not confirmed in the sources

| Provider | 1 Free tier | 2 Headless feed | 3 Web Push | 4 Prefs cat×channel | 5 Realtime | 6 Email | 7 Node SDK / envs |
|---|---|---|---|---|---|---|---|
| **Knock** | ✅ 10k msgs/mo, no expiry, no hard cap. Envs, prefs and feeds not gated | ✅ | ⚠️ via FCM web only (needs a Firebase project) | ✅ `categories.<id>.channel_types` | ✅ WebSocket, free | ✅ | ✅ / ✅ unlimited envs |
| **Novu Cloud** | ⚠️ 10k workflow runs/mo, **5 workflows max**, 30-day inbox retention | ✅ `@novu/js` | ✅ FCM webpush, Pushpad, Pusher Beams, OneSignal | ⚠️ per **workflow** × channel (no separate category concept) | ✅ WebSocket | ✅ | ✅ / ✅ 2 envs |
| **Courier** | ✅ 10k sends/mo. Test sends count toward the quota | ✅ `courier-js` | ⚠️ via a 3rd-party provider (Pusher Beams web mode, OneSignal). FCM docs cover mobile only | ✅ subscription topics + per-user `custom_routing` | ✅ WebSocket | ✅ | ✅ / ✅ Test + Prod |
| **SuprSend** | ❌ 10k/mo, but **preferences gated to Business** (30-day full trial, then Free) | ✅ (headless docs are React-core hooks) | ✅ native VAPID + service worker | ❌ on Free (works on Business) | ✅ | ✅ | ✅ / ✅ multiple envs |
| **MagicBell** | ⚠️ **1,000 deliveries/mo** (each channel counts), **1 project** | ✅ list, unread count, read/seen/archive | ✅ native VAPID | ✅ `categories[].channels[].enabled` | ⚠️ Ably-based; details not confirmed | ✅ | ✅ / ⚠️ 1 project on Free |
| **OneSignal** | ✅ 10k email/mo, web push free | ❌ no end-user feed API found | ✅ native | ❌ tags/subscriptions only, no category×channel prefs API | n/a | ✅ | ✅ / ? |
| **Pingram** (ex-NotificationAPI) | ? pricing page lists only email 3k/mo, SMS 100 | ? docs say JS Core has read/unread/archive | ? docs describe web push | ? per-type × channel (`INAPP_WEB`, `WEB_PUSH`) | ? WebSocket per docs | ✅ | ? |

## Per provider

### Knock
- Free: 10,000 messages/mo, with no hard cap. "Environments: Unlimited", "Preferences: Yes" and "Feeds: Unlimited … Feed API" on every plan. Gated: email previews, branding removal, i18n. Logs kept 30 days. https://knock.app/pricing
- Feed: list items endpoint. `FeedMetadata` returns `total_count`, `unread_count` and `unseen_count`. Messages can be marked seen/read/interacted/archived. https://docs.knock.app/in-app-ui/api-overview, https://docs.knock.app/api-reference/users/feeds/list_items, https://docs.knock.app/send-notifications/message-statuses
- Realtime: WebSocket `new-message` event. It carries badge counts, not the full message, and may be throttled. Same page as above.
- Web Push: no native VAPID channel. Supported providers are APNs, FCM, Expo, SNS and OneSignal. For web push, Knock's docs point to the FCM web SDK plus `firebase-messaging-sw.js`, with the token stored as the user's FCM channel data. https://docs.knock.app/integrations/push/overview, https://docs.knock.app/tutorials/sending-web-push-notifications-with-fcm
- Prefs: a per-user `PreferenceSet` with `categories.<key>.channel_types.{email,in_app_feed,push…}`. Set it with `users.setPreferences`, which has a merge option. https://docs.knock.app/preferences/overview

### Novu Cloud
- Free: 10K workflow runs/mo and 60 events RPS. **5 workflows**, 2 environments, 3 team members, unlimited subscribers. Inbox feed kept 30 days, activity feed 24h. Digest and delay windows are capped at 24h. All channels included. Gated: branding removal, webhooks, i18n, RBAC. https://novu.co/pricing
- Feed (`@novu/js`): `notifications.list/count/read/unread/seen/seenAll/archive/unarchive/readAll/archiveAll`. https://docs.novu.co/platform/sdks/javascript
- Realtime: WebSocket events such as `notifications.notification_received` and `unread_count_changed`. Missed events are not replayed, so refetch after a reconnect. Same page as above.
- Web Push: FCM "webpush" for browsers, plus Pushpad, Pusher Beams and OneSignal. https://docs.novu.co/platform/integrations/push/fcm, https://docs.novu.co/platform/integrations/push/pushpad, https://docs.novu.co/platform/integrations/push
- Prefs: per workflow × channel, plus global per-channel defaults, stored per environment. `preferences.list()/update()/bulkUpdate()`. There is no separate "category" layer: a category maps to a workflow, and the 5-workflow cap on Free limits how many categories you can have. https://docs.novu.co/platform/concepts/preferences

### Courier
- Free: 10,000 sends/mo. Test-environment sends count toward the quota. Over the limit, you add a card and move to Business. Custom environments are Enterprise only (Test + Prod are standard). https://www.courier.com/pricing, https://www.courier.com/docs/guides/go-live.md
- Feed (`courier-js`): `inbox.getMessages`, `getUnreadMessageCount`, `read/unread/open/archive`. Realtime through `inbox.socket.connect()` and `addMessageEventListener`. Needs a user JWT. https://www.courier.com/docs/sdk-libraries/courier-js-web.md
- Web Push: the push list includes FCM, OneSignal, Pusher Beams (which has a web mode) and MagicBell. The FCM page covers mobile only, so browser push runs through a 3rd-party push provider. https://www.courier.com/docs/integrations/push/overview.md, https://www.courier.com/docs/integrations/push/firebase-fcm.md
- Prefs: subscription topics (OPTED_IN, OPTED_OUT or REQUIRED), each with per-user channel `custom_routing`. https://www.courier.com/docs/platform/preferences/preferences-overview

### SuprSend
- Free: 10,000 notifications/mo. Inbox (headless included), web push and multiple envs are available. **Gated to Business:** channel preferences, category preferences and preference center. Also gated: digest, batching and throttling. A 30-day full trial falls back to Free. https://www.suprsend.com/pricing
- This fails must #4 on Free. It would pass on Business, where the category × channel data model exists (`categories[].opt_out_channels`). https://docs.suprsend.com/docs/user-preferences
- Web Push: native VAPID. SuprSend generates the keys and you add a `serviceworker.js` using `registerPush()`. https://docs.suprsend.com/docs/js-webpush
- Feed: `useFeedClient().markAsSeen/markAsRead`, with realtime through `SuprSendFeedProvider`. The documented headless layer is React hooks. https://docs.suprsend.com/docs/headless-inbox

### MagicBell
- Free ("Builder"): **1,000 deliveries/mo**, where each channel counts as one delivery. 1 project, unlimited users. https://www.magicbell.com/pricing
- API: list, count unread, mark read/seen/unread, archive/unarchive, plus all-read/seen/archive. Prefs through `GET/PUT /channels/user_preferences`, with `categories[{key, channels[{name, enabled}]}]`. Realtime is Ably-based (the in-app token has an Ably `connection_id`). https://www.magicbell.com/docs/api/reference
- Web Push: native VAPID. The device token stores the `PushSubscription` endpoint plus the p256dh and auth keys. https://www.magicbell.com/docs/channels/web_push
- Node: `magicbell-js` `ProjectClient` (server) and `UserClient`. https://www.magicbell.com/docs/libraries/magicbell-js

### OneSignal
- Free: 10k email/mo and "10,000 free web push". Mobile push and in-app messaging are unlimited up to 1k MAU. https://onesignal.com/pricing
- Fails #2 and #4. "In-app messaging" means marketing modals, not a feed. The message API lists sent campaigns and gives users no inbox. Preferences are tags/subscriptions, not category × channel. https://documentation.onesignal.com/reference/view-messages, https://documentation.onesignal.com/docs/en/web-sdk-reference
- Still useful as a **web push transport** behind Knock, Novu or Courier.

### Not fully evaluated
- **Pingram** (notificationapi.com now redirects here): the pricing page gives email 3k/mo and SMS 100/mo on free, and no in-app/push limits. Docs pages (pingram.io/docs/...) returned 404 to the fetcher. Search snippets of those docs describe headless JS Core (WebSocket, read/archive), web push and per-type × channel preferences. Unverified. https://www.pingram.io/pricing
- **Engagespot**: the pricing page returned 404 and free-tier limits are unconfirmed. https://docs.engagespot.co/docs/introduction/getting-started/

## Shortlist (trade-offs)

1. **Knock**: meets every must, and its free tier is the most generous (unlimited envs, prefs and feeds). Its category × channel model fits exactly. Trade-off: no native web push, so we need a Firebase project and the FCM web SDK.
2. **Novu Cloud**: meets every must. It has native-ish web push options (FCM web, Pushpad) and the richest headless JS SDK. Trade-off: preferences are per workflow, not per category, and Free caps us at **5 workflows**. Inbox is kept 30 days and digests are capped at 24h on Free.
3. **Courier**: meets every must, with good headless inbox, topics and per-channel prefs. Trade-off: browser push needs a 3rd-party push provider (Pusher Beams or OneSignal), and test sends consume the 10k quota.
4. **MagicBell**: the cleanest fit on features (native VAPID, category × channel prefs, full feed API). Trade-off: the Free tier is tiny (1k deliveries, 1 project, so no separate dev/prod), and the next plan costs $249/mo.

Excluded: **SuprSend** (preferences are gated on Free) and **OneSignal** (no feed and no category prefs, though it can serve as a push transport).
