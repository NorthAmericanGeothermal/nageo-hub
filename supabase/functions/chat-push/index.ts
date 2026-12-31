import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const CORS = {
  "Access-Control-Allow-Origin": "https://northamericangeothermal.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Sends the pop-up alerts for one message. Only its sender can ask, and only once.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: auth } = await db.auth.getUser(jwt);
    if (!auth?.user) return reply({ error: "Sign in at the hub first." }, 401);
    const { id, key } = await req.json();

    // The signing key is made here the first time, so it never leaves the server.
    const keys = async () => {
      const read = () => db.from("chat_keys").select("pub,priv").eq("id", 1).maybeSingle();
      let r = await read();
      if (r.error) throw r.error;
      if (!r.data) {
        const k = webpush.generateVAPIDKeys();
        await db.from("chat_keys").insert({ id: 1, pub: k.publicKey, priv: k.privateKey }); // loses quietly if another call got there first
        r = await read();
        if (r.error || !r.data) throw r.error || new Error("No signing key");
      }
      return r.data as { pub: string; priv: string };
    };
    // Active staff only.
    const people = await db.rpc("chat_push_staff");
    if (people.error) throw people.error;
    const staff = people.data as { user_id: string; full_name: string }[];
    const from = staff.find((p) => p.user_id === auth.user.id);
    if (key) {
      if (!from) return reply({ error: "This account does not have access." }, 403);
      return reply({ key: (await keys()).pub });
    }

    const { data: msg, error } = await db.from("chat_messages")
      .update({ pushed_at: new Date().toISOString() })
      .eq("id", id).eq("sender", auth.user.id).is("pushed_at", null)
      .select("id,sender,recipient,room_id,body,photo,file_name,mentions").maybeSingle();
    if (error) throw error;
    if (!msg) return reply({ sent: 0 });

    if (!from) return reply({ error: "This account does not have access." }, 403);
    let room: { name: string } | null = null;
    let members: Set<string> | null = null;
    if (msg.room_id) {
      const r = await db.from("chat_rooms").select("name").eq("id", msg.room_id).single();
      if (r.error) throw r.error;
      room = r.data;
      const m = await db.rpc("chat_room_audience", { p_room: msg.room_id });
      if (m.error) throw m.error;
      members = new Set((m.data as { user_id: string }[]).map((x) => x.user_id));
    }
    const to = staff.map((p) => p.user_id).filter((u) =>
      u !== msg.sender && (!msg.recipient || u === msg.recipient) && (!members || members.has(u)));
    if (!to.length) return reply({ sent: 0 });
    const { data: subs } = await db.from("chat_push_subs").select("user_id,endpoint,p256dh,auth").in("user_id", to);

    const vapid = await keys();
    webpush.setVapidDetails("https://northamericangeothermal.github.io/nageo-hub/", vapid.pub, vapid.priv);
    const where = room ? " in " + room.name : " to Everyone";
    const tagged = new Set((msg.mentions || []) as string[]);
    const payload = (user: string) => JSON.stringify({
      id: msg.id,
      thread: msg.room_id ? "r:" + msg.room_id : msg.recipient ? msg.sender : "all",
      title: msg.recipient ? from.full_name : from.full_name + (tagged.has(user) ? " tagged you" : "") + (tagged.has(user) && !room ? "" : where),
      body: !msg.body ? (msg.file_name ? "Sent a file: " + msg.file_name : "Sent a photo") : msg.body.length > 160 ? msg.body.slice(0, 157) + "..." : msg.body,
    });
    let sent = 0;
    await Promise.all((subs || []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload(s.user_id), { TTL: 86400, urgency: "high" });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await db.from("chat_push_subs").delete().eq("endpoint", s.endpoint);
        else console.error("push failed", code, String(e));
      }
    }));
    return reply({ sent });
  } catch (e) {
    console.error(e);
    return reply({ error: "Could not send alerts." }, 500);
  }
});
