// Admin-only user management: list app users and reset a user's password.
// The caller must be signed in and have role 'admin' in public.app_users.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = ["https://batty0810.github.io", "http://localhost:8000"];

function cors(req: Request) {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

Deno.serve(async (req) => {
  const headers = { ...cors(req), "Content-Type": "application/json" };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Who is calling?
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return reply(401, { error: "Not signed in" });
  const { data: me, error: meErr } = await admin.auth.getUser(token);
  if (meErr || !me?.user?.email) return reply(401, { error: "Not signed in" });
  const { data: access } = await admin.from("app_users").select("role").eq("email", me.user.email.toLowerCase()).maybeSingle();
  if (access?.role !== "admin") return reply(403, { error: "Admins only" });

  let body: { action?: string; email?: string; password?: string };
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid request" }); }

  const { data: list, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (listErr) return reply(500, { error: listErr.message });
  const authByEmail = new Map(list.users.map((u) => [(u.email ?? "").toLowerCase(), u]));

  if (body.action === "list") {
    const { data: appUsers, error } = await admin.from("app_users").select("email, role").order("email");
    if (error) return reply(500, { error: error.message });
    return reply(200, {
      users: appUsers.map((a) => {
        const u = authByEmail.get(a.email);
        return {
          email: a.email,
          role: a.role,
          has_account: !!u,
          last_sign_in_at: u?.last_sign_in_at ?? null,
          must_change_password: !!u?.user_metadata?.must_change_password,
        };
      }),
    });
  }

  if (body.action === "reset") {
    const email = (body.email ?? "").toLowerCase();
    const password = body.password ?? "";
    if (password.length < 10) return reply(400, { error: "Temporary password must be at least 10 characters" });
    const u = authByEmail.get(email);
    if (!u) return reply(404, { error: "No account for that email" });
    const { error } = await admin.auth.admin.updateUserById(u.id, {
      password,
      user_metadata: { ...(u.user_metadata ?? {}), must_change_password: true },
    });
    if (error) return reply(400, { error: error.message });
    console.log(`password reset for ${email} by ${me.user.email}`);
    return reply(200, { ok: true });
  }

  return reply(400, { error: "Unknown action" });
});
