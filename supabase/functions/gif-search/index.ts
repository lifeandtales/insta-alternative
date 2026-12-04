import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const searches = new Map<string, number[]>();
let lastSweep = 0;
let retryUntil = 0;

function json(data: unknown, status = 200, retryAfter?: string) {
  return Response.json(data, { status, headers: retryAfter ? { ...headers, "Retry-After": retryAfter } : headers });
}

function publicUrl(raw: unknown, media = false) {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    return !media || (url.hostname === "media.gifs.so" && url.pathname.startsWith("/assets/")) ? url.href : null;
  } catch {
    return null;
  }
}

// The provider's account-wide limits remain the hard cap. This also limits bursts from one user.
function takeSearch(user: string) {
  const now = Date.now();
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [id, times] of searches) {
      if (now - times.at(-1)! >= 60_000) searches.delete(id);
    }
  }
  const recent = (searches.get(user) || []).filter(time => now - time < 60_000);
  if (recent.length >= 20) return Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000));
  recent.push(now);
  searches.set(user, recent);
  return 0;
}

async function storyGifAsset(raw: unknown) {
  const url = publicUrl(raw, true);
  if (!url || !/^https:\/\/media\.gifs\.so\/assets\/[a-f\d]{64}\.(gif|mp4)$/i.test(url)) {
    return json({ error: "Invalid Story GIF asset" }, 400);
  }
  const maxBytes = 12 * 1024 * 1024;
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
  const expected = url.endsWith(".gif") ? "image/gif" : "video/mp4";
  if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== expected || !response.body) {
    return json({ error: "Story GIF asset is unavailable" }, 502);
  }
  if (Number(response.headers.get("Content-Length")) > maxBytes) {
    await response.body.cancel();
    return json({ error: "Story GIF asset is too large" }, 413);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return json({ error: "Story GIF asset is too large" }, 413);
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  return new Response(new Blob(chunks), { headers: { ...headers, "Content-Type": "application/octet-stream" } });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response(null, { headers });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const bearer = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer) return json({ error: "Sign in required" }, 401);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  const { data: auth, error: authError } = await db.auth.getUser(bearer);
  if (authError || !auth.user) return json({ error: "Sign in required" }, 401);

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid GIF search" }, 400);
  }
  if (input?.scope === "story-asset" && input?.conversationId === undefined) {
    const wait = takeSearch(auth.user.id);
    if (wait) return json({ error: "GIF export is busy. Try again shortly." }, 429, String(wait));
    try {
      return await storyGifAsset(input.url);
    } catch {
      return json({ error: "Story GIF asset is unavailable" }, 502);
    }
  }
  const query = typeof input?.query === "string" ? input.query.trim() : "";
  const offset = input?.offset ?? 0;
  const isStory = input?.scope === "story" && input?.conversationId === undefined;
  const isChat = input?.scope === undefined && uuid.test(input?.conversationId || "");
  if ((!isStory && !isChat) || query.length > 80 ||
      !Number.isInteger(offset) || offset < 0 || offset > 20_000) {
    return json({ error: "Invalid GIF search" }, 400);
  }
  if (isChat) {
    const { data: chat, error: chatError } = await db.from("conversations").select("id")
      .eq("id", input.conversationId).maybeSingle();
    if (chatError || !chat) return json({ error: "Conversation unavailable" }, 403);
  }

  const apiKey = Deno.env.get("GIFS_SO_API_KEY");
  if (!apiKey) return json({ error: "GIF search is not available yet" }, 503);
  if (retryUntil > Date.now()) {
    return json({ error: "GIF search is busy. Try again later." }, 429, String(Math.ceil((retryUntil - Date.now()) / 1000)));
  }
  const wait = takeSearch(auth.user.id);
  if (wait) return json({ error: "GIF search is busy. Try again shortly." }, 429, String(wait));

  const endpoint = new URL("https://gifs.so/api/rest/gifs");
  endpoint.search = new URLSearchParams({ query, limit: "18", offset: String(offset), requestId: crypto.randomUUID() }).toString();
  const rankingVersion = input.rankingVersion;
  if (offset && typeof rankingVersion === "string" &&
      (rankingVersion === "catalog" || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(rankingVersion))) {
    endpoint.searchParams.set("rankingVersion", rankingVersion);
  }
  try {
    const response = await fetch(endpoint, {
      headers: { "x-api-key": apiKey, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 429) {
      const retryAfter = response.headers.get("Retry-After");
      const seconds = Number(retryAfter);
      const delay = seconds > 0 ? seconds * 1000 : Date.parse(retryAfter || "") - Date.now();
      retryUntil = Date.now() + (delay > 0 ? delay : 60_000);
      return json({ error: "GIF search is busy. Try again later." }, 429, String(Math.ceil((retryUntil - Date.now()) / 1000)));
    }
    if (!response.ok) return json({ error: "GIF search is currently unavailable" }, 503);
    const data = await response.json();
    if (!Array.isArray(data.items)) return json({ error: "GIF search is currently unavailable" }, 503);
    const items = data.items.slice(0, 18).flatMap((item: Record<string, unknown>) => {
      if (!item || typeof item.id !== "string" || !item.id || item.id.length > 128) return [];
      const gifUrl = publicUrl(item.gifUrl, true);
      const thumbnailUrl = publicUrl(item.thumbnailUrl, true);
      if (!gifUrl || !thumbnailUrl) return [];
      return [{
        id: item.id, gifUrl, thumbnailUrl, mp4Url: publicUrl(item.mp4Url, true),
        width: item.width,
        height: item.height,
        title: typeof item.title === "string" ? item.title.slice(0, 150) : "GIF",
        sourceUrl: publicUrl(item.sourceUrl),
      }];
    });
    const sponsors = Array.isArray(data.sponsors) ? data.sponsors.slice(0, 3).flatMap((item: Record<string, unknown>) => {
      const url = publicUrl(item?.url);
      return item?.sponsored === true && url && typeof item.name === "string" ? [{
        name: item.name.slice(0, 60), description: typeof item.description === "string" ? item.description.slice(0, 160) : "", url,
      }] : [];
    }) : [];
    const nextOffset = Number.isInteger(data.nextOffset) && data.nextOffset > offset && data.nextOffset <= 20_000
      ? data.nextOffset : null;
    return json({ items, sponsors, nextOffset, rankingVersion: data.rankingVersion });
  } catch {
    return json({ error: "GIF search is currently unavailable" }, 503);
  }
});
