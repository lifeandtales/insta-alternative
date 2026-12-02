# Agora audio and video calls

The existing one-to-one and group chat calling screens now use Agora RTC for microphone and camera media. Supabase still handles call ringing, Accept/Decline, membership, blocking, and call end. Live broadcasting remains on LiveKit; this change does not move it to Agora.

## Hosted setup

- Agora project: RTC Free package, token authentication with its primary certificate.
- Supabase Edge Function secrets: `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE`. Never put the certificate in app assets, GitHub, logs, or chat.
- Migration: `supabase/migrations/20261203000100_agora_call_transport.sql` adds transport labels and scoped Agora call RPCs while retaining existing WebRTC room data.
- Edge Function: `supabase/functions/agora-call-token/index.ts`, deployed with gateway JWT verification off because it explicitly authenticates the bearer token using `auth.getUser`. It issues a 120-second token only after checking the authenticated user's direct-call row or joined group call. It never accepts a client-supplied channel name or UID. The SDK renews tokens before expiry.
- Client SDK: pinned Agora Web RTC SDK 4.24.2 in `src/vendor/agora-rtc-4.24.2.js`. The Android APK bundles it; the browser app serves it as a local asset.

The project owner reported adding both Agora secrets. Their values cannot be read back from Supabase, so successful signed-in call authorization remains a real-account test.

## Test with two current builds

1. Update both Android devices to the same APK, sign in as different connected accounts, and call from a chat. Accept on the second device. Verify audio both directions, mute, end, decline, and timeout.
2. Repeat as a video call. Check both local and remote camera and audio, camera off/on, front-camera preview, and Android back handling.
3. Use a group with at least three accounts. Accept from two members, verify simultaneous audio/video, one member leaving without ending the others, caller ending the room, and blocked/removed members not getting a new token.
4. Test Wi-Fi/mobile network combinations, temporary network loss, and a call longer than two minutes to exercise token renewal.

Existing WebRTC calls can finish on older builds, but mixed-version participants should update before testing Agora calls. Android background/lock-screen ringing is still separate native push work. A token already issued before a block or group removal can remain usable for up to its short lifetime; the client polls call state and exits, but the Agora channel is not instant server-revoked. No phone-to-phone Agora media test has been completed by local build checks alone.

Agora's RTC Free package includes 10,000 standard minutes per month with service suspension on Free when exhausted; video can consume standard minutes faster. Monitor Agora usage while testing and do not add a paid plan or card unless explicitly intended.
