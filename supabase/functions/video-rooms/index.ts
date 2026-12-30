import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "https://northamericangeothermal.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const b64 = (a: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(a)));

// A short guest code, without letters and digits that look alike.
const CODE = "23456789abcdefghjkmnpqrstuvwxyz";
const inviteCode = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => CODE[n % CODE.length]).join("");

async function hashPw(pw: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256));
}

// The sign-in's id, read from a token that getUser has already verified.
function sessionId(jwt: string): string | null {
  try { return JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).session_id || null; }
  catch { return null; }
}

async function daily(path: string, method = "GET", body?: unknown) {
  const r = await fetch("https://api.daily.co/v1" + path, {
    method,
    headers: { Authorization: "Bearer " + Deno.env.get("DAILY_API_KEY"), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: auth } = await db.auth.getUser(jwt);
    if (!auth?.user) return reply({ error: "Sign in at the hub first." }, 401);
    const uid = auth.user.id;
    const sid = sessionId(jwt);

    // Read the person's own access as them, the same way the hub does.
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: "Bearer " + jwt } },
    });
    const { data: me, error: meError } = await asUser.from("staff_profiles").select("full_name,is_admin,active").eq("user_id", uid).maybeSingle();
    if (meError) throw meError;
    if (!me?.active) return reply({ error: "This account does not have access." }, 403);
    if (!me.is_admin) {
      const { data: app } = await asUser.from("staff_apps").select("app_key").eq("user_id", uid).eq("app_key", "video").maybeSingle();
      if (!app) return reply({ error: "Video Calls is not turned on for you. Ask Michael." }, 403);
    }
    if (!Deno.env.get("DAILY_API_KEY")) return reply({ error: "Daily is not connected yet (missing API key)." }, 503);

    const body = await req.json().catch(() => ({}));
    const password = String(body.password || "");

    if (body.action === "list") {
      const { data: rooms, error } = await db.from("video_rooms").select("id,name,daily_name,pw_hash,closed,created_by,invite").order("created_at");
      if (error) throw error;
      const { data: unlocks } = sid
        ? await db.from("video_unlocks").select("room_id").eq("session_id", sid).eq("user_id", uid)
        : { data: [] };
      const open = new Set((unlocks || []).map((u: { room_id: string }) => u.room_id));
      const presence = await daily("/presence");
      return reply({
        isAdmin: !!me.is_admin,
        rooms: rooms!.map((r) => ({
          id: r.id,
          name: r.name,
          locked: !!r.pw_hash,
          unlocked: open.has(r.id),
          closed: !!r.closed,
          canManage: me.is_admin || r.created_by === uid,
          invite: me.is_admin || r.created_by === uid ? r.invite : null,
          people: ((presence.data || {})[r.daily_name] || []).map((p: { userName?: string; userId?: string }) =>
            ({ name: p.userName || "Someone", ticket: me.is_admin ? p.userId : undefined })),
        })),
      });
    }

    if (body.action === "create") {
      const name = String(body.name || "").trim();
      if (!name || name.length > 40) return reply({ error: "Give the room a name (40 letters or fewer)." }, 400);
      if (password && password.length < 4) return reply({ error: "Room passwords need at least 4 characters." }, 400);
      const salt = password ? b64(crypto.getRandomValues(new Uint8Array(16))) : null;
      const dailyName = "nageo-" + crypto.randomUUID().slice(0, 18);
      const made = await daily("/rooms", "POST", { name: dailyName, privacy: "private", properties: { enable_screenshare: true } });
      if (!made.ok) return reply({ error: "Daily could not make the room: " + (made.data.info || made.status) }, 502);
      const { error } = await db.from("video_rooms").insert({
        name, daily_name: dailyName, created_by: uid,
        pw_salt: salt, pw_hash: salt ? await hashPw(password, salt) : null,
      });
      if (error) {
        await daily("/rooms/" + dailyName, "DELETE");
        return reply({ error: error.code === "23505" ? "A room with that name already exists." : error.message }, 400);
      }
      return reply({ ok: true });
    }

    const { data: room } = await db.from("video_rooms").select("*").eq("id", String(body.id || "")).maybeSingle();
    if (!room) return reply({ error: "That room no longer exists." }, 404);
    const canManage = me.is_admin || room.created_by === uid;

    // Removes guests from the guest list, so they have to ask again.
    const dropGuests = async () => {
      const { data: rows, error } = await db.from("video_guests").select("id").eq("room_id", room.id);
      if (error) throw error;
      const ids = (rows || []).map((g: { id: string }) => g.id);
      if (ids.length) await db.from("video_guests").update({ status: "removed" }).eq("room_id", room.id);
      return ids;
    };
    const eject = async (ids: string[]) => {
      for (let i = 0; i < ids.length; i += 100) {
        const out = await daily("/rooms/" + room.daily_name + "/eject", "POST", { user_ids: ids.slice(i, i + 100), ban: true });
        // 404 means nobody is in the room right now.
        if (!out.ok && out.status !== 404) throw new Error("eject failed " + out.status);
      }
    };

    if (body.action === "invite" || body.action === "invite_off") {
      if (!canManage) return reply({ error: "Only the person who made the room, or an admin, can manage its guest link." }, 403);
      let invite: string | null = null;
      if (body.action === "invite") invite = room.invite || inviteCode();
      const { error } = await db.from("video_rooms").update({ invite }).eq("id", room.id);
      if (error) throw error;
      if (!invite) await eject(await dropGuests());
      return reply({ ok: true, invite });
    }

    // Guest requests can only be seen and answered by a team member who is in the room right now,
    // so a locked room's guests are approved only by someone who got past its password.
    if (body.action === "requests" || body.action === "answer") {
      const presence = await daily("/presence");
      const here: { id: string; userId?: string }[] = (presence.data || {})[room.daily_name] || [];
      const { data: mine } = await db.from("video_tickets").select("ticket").eq("room_id", room.id).eq("user_id", uid);
      const inRoom = (mine || []).some((t: { ticket: string }) => here.some((p) => p.userId === t.ticket));
      if (!inRoom) return body.action === "requests" ? reply({ join: [], share: [] }) : reply({ error: "Join the room first." }, 403);

      if (body.action === "requests") {
        const { data: guests, error } = await db.from("video_guests").select("id,name,status,share,seen_at").eq("room_id", room.id);
        if (error) throw error;
        const fresh = new Date(Date.now() - 30_000).toISOString();
        const pick = (g: { id: string; name: string }) => ({ guest: g.id, name: g.name });
        return reply({
          join: (guests || []).filter((g: { status: string; seen_at: string }) => g.status === "waiting" && g.seen_at >= fresh).map(pick),
          share: (guests || []).filter((g: { status: string; share: string }) => g.status === "joined" && g.share === "asked").map(pick),
        });
      }

      const { data: guest } = await db.from("video_guests").select("*").eq("id", String(body.guest || "")).eq("room_id", room.id).maybeSingle();
      if (!guest) return reply({ error: "That guest has left." }, 404);
      if (body.kind === "join" && guest.status === "waiting") {
        await db.from("video_guests").update({ status: body.ok ? "admitted" : "denied" }).eq("id", guest.id);
      } else if (body.kind === "share" && guest.status === "joined") {
        if (body.ok) {
          const sessions = here.filter((p) => p.userId === guest.id);
          if (!sessions.length) return reply({ error: "That guest has left." }, 404);
          const data = Object.fromEntries(sessions.map((p) => [p.id, { canSend: ["video", "audio", "screenVideo", "screenAudio"] }]));
          const out = await daily("/rooms/" + room.daily_name + "/update-permissions", "POST", { data });
          if (!out.ok) return reply({ error: "Daily could not allow sharing. Try again." }, 502);
        }
        await db.from("video_guests").update({ share: body.ok ? "allowed" : "none" }).eq("id", guest.id);
      }
      return reply({ ok: true });
    }

    if (["kick", "kick_all", "lock_again", "close", "reopen"].includes(body.action)) {
      if (!me.is_admin) return reply({ error: "Only an admin can do that." }, 403);

      // Removes people (one person, or everyone) and cancels the passes they came in with.
      const kick = async (person?: string) => {
        let q = db.from("video_tickets").select("ticket").eq("room_id", room.id);
        if (person) q = q.eq("user_id", person);
        const { data: rows, error } = await q;
        if (error) throw error;
        const ids = (rows || []).map((r: { ticket: string }) => r.ticket);
        await eject(ids);
      };
      const forget = async (person?: string) => {
        let q = db.from("video_unlocks").delete().eq("room_id", room.id);
        if (person) q = q.eq("user_id", person);
        const { error } = await q;
        if (error) throw error;
      };

      if (body.action === "kick") {
        const { data: g } = await db.from("video_guests").select("id").eq("id", String(body.ticket || "")).eq("room_id", room.id).maybeSingle();
        if (g) {
          await db.from("video_guests").update({ status: "removed" }).eq("id", g.id);
          await eject([g.id]);
          return reply({ ok: true });
        }
        const { data: t } = await db.from("video_tickets").select("user_id").eq("ticket", String(body.ticket || "")).eq("room_id", room.id).maybeSingle();
        if (!t) return reply({ error: "That person has already left." }, 404);
        await forget(t.user_id);
        await kick(t.user_id);
      } else if (body.action === "lock_again") {
        await forget();
      } else if (body.action === "reopen") {
        await db.from("video_rooms").update({ closed: false }).eq("id", room.id);
      } else {
        if (body.action === "close") await db.from("video_rooms").update({ closed: true }).eq("id", room.id);
        await forget();
        await kick();
        await eject(await dropGuests());
      }
      return reply({ ok: true });
    }

    if (body.action === "delete") {
      if (!canManage) return reply({ error: "Only the person who made the room, or an admin, can delete it." }, 403);
      const gone = await daily("/rooms/" + room.daily_name, "DELETE");
      if (!gone.ok && gone.status !== 404) return reply({ error: "Daily could not delete the room. Try again." }, 502);
      await db.from("video_rooms").delete().eq("id", room.id);
      return reply({ ok: true });
    }

    if (body.action === "set_password") {
      if (!canManage) return reply({ error: "Only the person who made the room, or an admin, can change its password." }, 403);
      if (password && password.length < 4) return reply({ error: "Room passwords need at least 4 characters." }, 400);
      const salt = password ? b64(crypto.getRandomValues(new Uint8Array(16))) : null;
      const { error } = await db.from("video_rooms")
        .update({ pw_salt: salt, pw_hash: salt ? await hashPw(password, salt) : null }).eq("id", room.id);
      if (error) throw error;
      await db.from("video_pw_fails").delete().eq("room_id", room.id);
      await db.from("video_unlocks").delete().eq("room_id", room.id);
      return reply({ ok: true });
    }

    if (body.action === "join") {
      // Admins need the password too, so a locked room stays private. They can reset it if it is forgotten.
      if (room.closed && !me.is_admin) return reply({ error: "An admin has closed this room." }, 403);
      let unlocked = false;
      if (room.pw_hash && sid) {
        const { data: u } = await db.from("video_unlocks").select("room_id").eq("session_id", sid).eq("room_id", room.id).eq("user_id", uid).maybeSingle();
        unlocked = !!u;
      }
      if (room.pw_hash && !unlocked) {
        const { data: f } = await db.from("video_pw_fails").select("fails,last_fail").eq("user_id", uid).eq("room_id", room.id).maybeSingle();
        const recent = !!f && Date.now() - new Date(f.last_fail).getTime() < 10 * 60 * 1000;
        if (recent && f!.fails >= 5) return reply({ error: "Too many wrong tries. Wait 10 minutes." }, 429);
        if (!password) return reply({ error: "This room needs a password." }, 401);
        if (await hashPw(password, room.pw_salt) !== room.pw_hash) {
          await db.from("video_pw_fails").upsert({ user_id: uid, room_id: room.id, fails: recent ? f!.fails + 1 : 1, last_fail: new Date().toISOString() });
          return reply({ error: "Wrong password." }, 401);
        }
        await db.from("video_pw_fails").delete().eq("user_id", uid).eq("room_id", room.id);
        if (sid) await db.from("video_unlocks").upsert({ session_id: sid, room_id: room.id, user_id: uid });
      }
      const ticket = crypto.randomUUID();
      const { error: noTicket } = await db.from("video_tickets").insert({ ticket, room_id: room.id, user_id: uid });
      if (noTicket) throw noTicket;
      const token = await daily("/meeting-tokens", "POST", {
        properties: {
          room_name: room.daily_name, user_name: me.full_name, user_id: ticket, enable_screenshare: true,
          is_owner: !!me.is_admin,
          exp: Math.floor(Date.now() / 1000) + 4 * 3600, eject_at_token_exp: true,
        },
      });
      const info = await daily("/rooms/" + room.daily_name);
      if (!token.ok || !info.ok) return reply({ error: "Daily could not open the room. Try again." }, 502);
      return reply({ url: info.data.url, token: token.data.token });
    }

    return reply({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return reply({ error: "Something went wrong. Try again." }, 500);
  }
});
