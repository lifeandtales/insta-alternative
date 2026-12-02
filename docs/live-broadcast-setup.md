# Live broadcasts

## Setup status

The owner reports that the following setup is complete in the existing Supabase and LiveKit Cloud projects:

- The migration `supabase/migrations/20261119000200_live_broadcasts.sql` was run.
- `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` were saved as Supabase Edge Function secrets.
- The `live-broadcast` Edge Function was deployed, with **Verify JWT with legacy secret** turned off.
- The visibility migration `supabase/migrations/20261202085505_live_broadcast_visibility_rules.sql` was applied to the existing `social` project and confirmed in its migration history.
- The interactive migrations `20261202103000_live_interactive_sessions.sql`, `20261202124500_live_role_cleanup.sql`, `20261202132000_live_invite_message_state.sql`, `20261202135000_live_like_burst_limit.sql` and `20261202141000_live_invite_notifications_read.sql` were applied to the same project.
- The `live-broadcast` Edge Function was updated and deployed as version 3. The function validates Supabase bearer tokens itself; the gateway's legacy JWT toggle remains off.

The secrets and original project setup were reported by the owner; the current migration history and Edge Function version were independently confirmed. Keep the LiveKit API secret in Supabase only. No paid plan or purchase is part of this setup; stay within the free testing allowance and the account's current usage limits.

## Security and behavior

The active Edge Function validates the Supabase bearer token with `auth.getUser`, checks access through the caller's database permissions and issues short-lived LiveKit tokens. It uses Supabase's built-in `SUPABASE_URL` and `SUPABASE_ANON_KEY` secrets plus the three LiveKit secrets; it does not need a service-role key. The gateway's legacy JWT verification toggle being off does not remove the function's own user validation.

Public host accounts can be watched by any signed-in account. Private host accounts can be watched only by the host and accepted followers. A block in either direction denies joining. The database row policy and `live_broadcast_role` RPC are checked before the Edge Function issues a token. Viewer tokens can subscribe but cannot publish camera, microphone or data. Only the broadcaster and one transactionally accepted co-host can publish audio/video; live data publishing stays disabled.

The Home Stories header shows live circles only for the host and accepted followers, before ordinary Stories, while the broadcast remains active. On a host profile, the profile photo gets a tappable LIVE badge only when the signed-in viewer is authorized; this lets non-followers join a public host's live without listing it in their Home feed.

The room is immersive; Android hides its system bars through a native bridge and restores them on exit. Other browsers use a fullscreen dialog. Press Escape, Android Back or the top-right X to leave. The host has mic, camera and deliberate End live controls. The count is connected viewer devices, excluding the host and co-host; it is not a unique-account count. Comments are persisted and delivered through Supabase Realtime; the host sees read-only comments. Viewer hearts create anonymous like events and animate for the host, with at most 40 floating hearts rendered at once.

Hosts can invite an accepted follower from the live popup. The invitation appears in Messages and in-app Notifications with Join and Deny actions. Acceptance locks the broadcast row and a unique partial index enforces one co-host. The co-host role is rechecked and can be revoked; co-host leave/revoke does not end the host's stream. Ending a live revokes invites and closes the LiveKit room. OS push notifications, background broadcasting, recording and saved replays are not included.

## Build and use

`src/core/live-config.js` is set to `livekit`. Build a fresh normal Android app with:

```sh
android/build-apk.sh app
```

The build creates `outputs/insta-alternative-debug.apk`; the delivered replacement is `outputs/insta-alternative-livekit.apk`. Install it over the existing app, open Add Story → Go Live, and allow camera and microphone access. Followers are notified after publishing succeeds. Authorized viewers can tap the Home live circle or profile-photo LIVE badge.

The web app also uses this mode in the workspace, but its hosted copy changes only after a separate publication. No web publication is included in this APK task.

## Checks still needed with real accounts/devices

Focused checks cover public non-follower joins, accepted private followers, private non-followers, blocked viewers, viewer/co-host token grants, one co-host slot, persisted invites, comment/like permissions, count identity rules and both LIVE indicators. The hosted migration history and Edge Function deployment were confirmed. These checks do not prove the expanded co-host/media transport or physical Android flow. The owner previously reported a successful first LiveKit stream test; no device test of this expanded feature set is claimed here. Verify host/co-host audio/video, Messages/Notifications, mic/camera and end/leave/revoke behavior with public, private, blocked and non-follower accounts on devices. Also try Wi-Fi and mobile data.

The host sends a heartbeat every 15 seconds. A missing heartbeat makes the session unavailable after 90 seconds; app viewers check validity every 15 seconds. Brief stale indicators are possible after a crash or network loss. Signed tokens expire for new joins after two minutes; access checks for an already-connected app are periodic.

References: [LiveKit media](https://docs.livekit.io/transport/media/), [tokens and grants](https://docs.livekit.io/frontends/reference/tokens-grants/), [room service API](https://docs.livekit.io/reference/other/roomservice-api/).

## Final access hardening

The owner explicitly approved `20261202143000_live_interaction_access_guard.sql`; it is now applied. A missing live role is denied in comment/like RPCs. A transaction-only hosted check confirmed both calls reject an unavailable broadcast without retaining test data. Expanded co-host flows still need physical device validation; The implementation is included in the authorized GitHub push.

## Phone feedback corrections — 2 December

Camera/mic preflight now shows a real local preview before Go live, enables the button only after tracks open, and reuses the prepared tracks when publishing. Connecting feedback appears immediately; LIVE is shown after server activation. The old stage height is overridden so camera video fills the room. Local mirroring is disabled. Count, comments, options and invite controls remain visible while only exit/mic/camera/end controls auto-hide or toggle. Follower picker has search, Done and backdrop dismiss. Host/co-host filters process camera frames for publication; viewer filters change that viewer's display only. Camera processor cleanup is tested. Comments setup errors no longer disconnect successful media. No new backend migration is needed. New real-device transport/reconnecting and filter behavior still need testing; no measured network reliability improvement is claimed. These phone-feedback changes are included in the authorized follow-up push.

Home ordering correction: Your/Add Story stays first; live circles follow it before other accounts’ ordinary stories. Create stays in its existing row. Desktop live dialog uses the visible app-shell bounds and resizes with that column; mobile remains fullscreen. These additional frontend changes require no migration.

Filter picker now matches the requested circular camera-thumbnail strip: horizontal scrolling, active ring, Cancel to restore previous filter and Done to retain selection. Thumbnails refresh while the strip is visible and stop on close. Phone-feedback corrections are included in the authorized follow-up GitHub push. No new SQL needed.
