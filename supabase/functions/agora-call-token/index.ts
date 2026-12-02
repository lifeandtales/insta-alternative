import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import agoraToken from "npm:agora-token@2.0.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: cors });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const bearer = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer) return json({ error: "Sign in required" }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const appId = Deno.env.get("AGORA_APP_ID");
  const certificate = Deno.env.get("AGORA_APP_CERTIFICATE");
  if (!url || !anonKey || !appId || !certificate) return json({ error: "Calling unavailable" }, 503);

  const db = createClient(url, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  const { data: auth, error: authError } = await db.auth.getUser(bearer);
  if (authError || !auth.user) return json({ error: "Sign in required" }, 401);

  let input: { callId?: string; callType?: string };
  try { input = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.callId || "")) {
    return json({ error: "Invalid call" }, 400);
  }

  const id = input.callId!;
  let channel: string;
  if (input.callType === "direct") {
    const { data: call, error } = await db.from("direct_calls")
      .select("id,caller_id,recipient_id,status,expires_at,transport")
      .eq("id", id).maybeSingle();
    if (error || !call || call.transport !== "agora" || Date.parse(call.expires_at) <= Date.now() ||
        !["ringing", "accepted"].includes(call.status) ||
        (call.caller_id !== auth.user.id && call.recipient_id !== auth.user.id) ||
        (call.recipient_id === auth.user.id && call.status !== "accepted")) {
      const { data: guest, error: guestError } = await db.rpc("agora_call_guest_status", { target: id });
      if (guestError || guest?.joined !== true) return json({ error: "Call unavailable" }, 403);
    }
    channel = `direct_${id}`;
  } else if (input.callType === "group") {
    const { data: allowed, error } = await db.rpc("agora_group_call_allowed", { target: id });
    if (error || allowed !== true) return json({ error: "Call unavailable" }, 403);
    channel = `group_${id}`;
  } else return json({ error: "Invalid call type" }, 400);

  const uid = auth.user.id;
  const expiresIn = 120;
  const token = agoraToken.RtcTokenBuilder.buildTokenWithUserAccount(
    appId, certificate, channel, uid, agoraToken.RtcRole.PUBLISHER, expiresIn, expiresIn,
  );
  if (!token) return json({ error: "Calling unavailable" }, 503);
  return json({ appId, channel, uid, token, expiresIn });
});
