# Live broadcasts

## Setup status

The owner reports that the following setup is complete in the existing Supabase and LiveKit Cloud projects:

- The migration `supabase/migrations/20261119000200_live_broadcasts.sql` was run.
- `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` were saved as Supabase Edge Function secrets.
- The `live-broadcast` Edge Function was deployed, with **Verify JWT with legacy secret** turned off.
- The visibility migration `supabase/migrations/20261202085505_live_broadcast_visibility_rules.sql` was applied to the existing `social` project and confirmed in its migration history.

These steps were reported by the owner and have not been independently checked against the hosted projects. Keep the LiveKit API secret in Supabase only. No paid plan or purchase is part of this setup; stay within the free testing allowance and the account's current usage limits.

## Security and behavior

The active Edge Function validates the Supabase bearer token with `auth.getUser`, checks access through the caller's database permissions and issues short-lived LiveKit tokens. It uses Supabase's built-in `SUPABASE_URL` and `SUPABASE_ANON_KEY` secrets plus the three LiveKit secrets; it does not need a service-role key. The gateway's legacy JWT verification toggle being off does not remove the function's own user validation.

Public host accounts can be watched by any signed-in account. Private host accounts can be watched only by the host and accepted followers. A block in either direction denies joining. The database row policy is also the check used by the Edge Function before it issues a token. Viewer tokens can subscribe but cannot publish camera, microphone or data; only the broadcaster can publish. Live notices are inside the app. This does not add OS push notifications, background broadcasting, recording or saved replays.

The Home Stories header shows live circles only for the host and accepted followers, before ordinary Stories, while the broadcast remains active. On a host profile, the profile photo gets a tappable LIVE badge only when the signed-in viewer is authorized; this lets non-followers join a public host's live without listing it in their Home feed.

## Build and use

`src/core/live-config.js` is set to `livekit`. Build a fresh normal Android app with:

```sh
android/build-apk.sh app
```

The build creates `outputs/insta-alternative-debug.apk`. The current visibility-rules replacement is `outputs/insta-alternative-livekit.apk`. Install it over the existing app, open Add Story → Go Live, and allow camera and microphone access. Followers are notified after publishing succeeds. Authorized viewers can tap the Home live circle, profile-photo LIVE badge or in-app notification.

The web app also uses this mode in the workspace, but its hosted copy changes only after a separate publication. No web publication is included in this APK task.

## Checks still needed with real accounts/devices

Focused checks cover public non-follower joins, accepted private followers, private non-followers, blocked viewers, subscribe-only token grants and both LIVE indicators. The hosted migration history, live authorization definitions and table grants were verified after applying the migration. These checks do not prove real media transport or a physical Android flow. Try a public host with a non-follower, a private host with an accepted follower and a non-follower, plus a blocked account; verify audio/video, camera/mic controls and end/leave behavior on devices. Also try Wi-Fi and mobile data. No real transport or physical-device check is claimed by this build.

The host sends a heartbeat every 15 seconds. A missing heartbeat makes the session unavailable after 90 seconds; app viewers check validity every 15 seconds. Brief stale indicators are possible after a crash or network loss. Signed tokens expire for new joins after two minutes; access checks for an already-connected app are periodic.

References: [LiveKit media](https://docs.livekit.io/transport/media/), [tokens and grants](https://docs.livekit.io/frontends/reference/tokens-grants/), [room service API](https://docs.livekit.io/reference/other/roomservice-api/).
