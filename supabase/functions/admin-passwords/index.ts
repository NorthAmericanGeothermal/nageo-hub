// Admin-only staff accounts: set a password, add a person, list sign-in emails,
// remove (block sign-in) and restore. The caller must be an active admin.
// Staff rows are read and written as the signed-in admin; the service key is
// used only for sign-in accounts.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const goodPassword = (p: string) => p.length >= 14 && p.length <= 72;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /i, "");
    const { data: who, error: whoErr } = await sb.auth.getUser(token);
    if (whoErr || !who?.user) return json({ error: "Sign in first." }, 401);
    const asAdmin = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: me } = await asAdmin.from("staff_profiles").select("is_admin, active").eq("user_id", who.user.id).maybeSingle();
    if (!me?.is_admin || !me?.active) return json({ error: "Admins only." }, 403);

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "list") {
      const { data, error } = await sb.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, emails: Object.fromEntries(data.users.map((u) => [u.id, u.email])) });
    }

    if (action === "create") {
      const email = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      if (!/^[a-z0-9._-]+@northamericangeo\.com$/.test(email)) return json({ error: "Company email addresses only." }, 400);
      if (!goodPassword(password)) return json({ error: "Password must be 14 to 72 characters." }, 400);
      const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true });
      return error ? json({ error: error.message }, 400) : json({ ok: true, user_id: data.user.id });
    }

    // Everything below acts on an existing staff account other than your own.
    const id = String(body.user_id ?? "");
    if (id === who.user.id) return json({ error: "You can't do that to your own account." }, 400);
    const { data: target } = await asAdmin.from("staff_profiles").select("user_id").eq("user_id", id).maybeSingle();
    if (!target) return json({ error: "Not a staff account." }, 404);

    if (action === "set") {
      const password = String(body.password ?? "");
      if (!goodPassword(password)) return json({ error: "Password must be 14 to 72 characters." }, 400);
      const { error } = await sb.auth.admin.updateUserById(id, { password });
      return error ? json({ error: error.message }, 400) : json({ ok: true });
    }
    if (action === "remove") {
      // Turn the profile off first: the sites and the database check this.
      const off = await asAdmin.from("staff_profiles").update({ active: false, is_admin: false }).eq("user_id", id);
      if (off.error) return json({ error: off.error.message }, 400);
      const apps = await asAdmin.from("staff_apps").delete().eq("user_id", id);
      if (apps.error) return json({ error: apps.error.message }, 400);
      const { error } = await sb.auth.admin.updateUserById(id, {
        password: crypto.randomUUID() + crypto.randomUUID().slice(0, 8),
        ban_duration: "876000h",
      });
      return error ? json({ error: error.message }, 400) : json({ ok: true });
    }
    if (action === "restore") {
      const { error } = await sb.auth.admin.updateUserById(id, { ban_duration: "none" });
      if (error) return json({ error: error.message }, 400);
      const on = await asAdmin.from("staff_profiles").update({ active: true }).eq("user_id", id);
      return on.error ? json({ error: on.error.message }, 400) : json({ ok: true });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("admin-passwords", e);
    return json({ error: "Something went wrong." }, 500);
  }
});
