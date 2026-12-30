// Public endpoint for invited guests (no sign-in). A guest can only ask to join one room,
// and gets a Daily pass only after a signed-in team member in that room lets them in.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// The guest page is moving to the company address; both are allowed during the move.
const ORIGINS = ["https://northamericangeothermal.github.io", "https://meet.northamericangeo.com"];
const CORS = {
  "Access-Control-Allow-Origin": "https://northamericangeothermal.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function daily(path: string, method = "GET", body?: unknown) {
  const r = await fetch("https://api.daily.co/v1" + path, {
    method,
    headers: { Authorization: "Bearer " + Deno.env.get("DAILY_API_KEY"), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const body = await req.json().catch(() => ({}));

    if (body.action === "knock") {
      const invite = String(body.invite || "");
      const name = String(body.name || "").trim().slice(0, 40);
      if (!name) return reply({ error: "Type your name first." }, 400);
      const { data: room, error } = invite
        ? await db.from("video_rooms").select("id,name,closed").eq("invite", invite).maybeSingle()
        : { data: null, error: null };
      if (error) throw error;
      if (!room || room.closed) return reply({ error: "This link is not active. Ask for a new one." }, 404);
      // Limits so a leaked link cannot flood the team with requests.
      const { data: recent } = await db.from("video_guests").select("status,seen_at").eq("room_id", room.id).gte("created_at", ago(3600_000));
      const waiting = (recent || []).filter((g: { status: string; seen_at: string }) => g.status === "waiting" && g.seen_at >= ago(30_000));
      if (waiting.length >= 5 || (recent || []).length >= 30) return reply({ error: "Too many requests for this room. Try again later." }, 429);
      const id = crypto.randomUUID();
      const { error: insError } = await db.from("video_guests")
        .insert({ id, room_id: room.id, name, status: "waiting", share: "none", created_at: ago(0), seen_at: ago(0) });
      if (insError) throw insError;
      return reply({ id, room: room.name });
    }

    const { data: guest } = await db.from("video_guests").select("*").eq("id", String(body.id || "")).maybeSingle();
    if (!guest) return reply({ status: "removed" });
    const { data: room } = await db.from("video_rooms").select("id,daily_name,closed,invite").eq("id", guest.room_id).maybeSingle();
    if (!room || room.closed || !room.invite) return reply({ status: "removed" });

    if (body.action === "ask_share") {
      if (guest.status === "joined" && guest.share === "none") await db.from("video_guests").update({ share: "asked" }).eq("id", guest.id);
      return reply({ ok: true });
    }

    if (body.action === "status") {
      await db.from("video_guests").update({ seen_at: ago(0) }).eq("id", guest.id);
      if (guest.status === "admitted") {
        // One pass per approval: coming back after leaving means asking again.
        const token = await daily("/meeting-tokens", "POST", {
          properties: {
            room_name: room.daily_name, user_name: guest.name + " (guest)", user_id: guest.id, is_owner: false,
            enable_screenshare: true, permissions: { canSend: ["video", "audio"] },
            exp: Math.floor(Date.now() / 1000) + 2 * 3600, eject_at_token_exp: true,
          },
        });
        const info = await daily("/rooms/" + room.daily_name);
        if (!token.ok || !info.ok) return reply({ error: "Could not open the room. Try again." }, 502);
        await db.from("video_guests").update({ status: "joined" }).eq("id", guest.id);
        return reply({ status: "admitted", url: info.data.url, token: token.data.token });
      }
      let host = false;
      if (guest.status === "joined") {
        const presence = await daily("/presence");
        const ids = ((presence.data || {})[room.daily_name] || []).map((p: { userId?: string }) => p.userId);
        const { data: staff } = await db.from("video_tickets").select("ticket").eq("room_id", room.id);
        host = !presence.ok || (staff || []).some((t: { ticket: string }) => ids.includes(t.ticket));
      }
      return reply({ status: guest.status, share: guest.share, host });
    }

    return reply({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return reply({ error: "Something went wrong. Try again." }, 500);
  }
}

Deno.serve(async (req) => {
  const res = await handle(req);
  const origin = req.headers.get("Origin") || "";
  if (ORIGINS.includes(origin)) res.headers.set("Access-Control-Allow-Origin", origin);
  return res;
});
