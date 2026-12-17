import { createClient } from "npm:@supabase/supabase-js@2.107.0";

const allowedOrigin = "https://longbq283.github.io";
const headers = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const auth = { persistSession: false, autoRefreshToken: false };

const reply = (status: number, payload: Record<string, unknown>) => Response.json(payload, { status, headers });
const fail = (status: number, code: string) => reply(status, { code });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function databaseError(error: { code: string; message: string }) {
  if (error.code === "42501") return fail(403, "42501");
  if (error.code === "PGRST202") return fail(503, "OT_PROVISION_MIGRATION");
  if (error.code === "23505") return fail(409, "23505");
  if (["OT_PROFILE_EXISTS", "OT_ACTIVATION_RESERVED", "OT_PROJECT_INACTIVE", "OT_INVALID"].includes(error.message)) {
    return fail(400, error.message);
  }
  return fail(500, "OT_ACTIVATION_SETUP");
}

Deno.serve(async request => {
  if (request.headers.get("origin") !== allowedOrigin) return fail(403, "42501");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return fail(405, "OT_INVALID");

  const input = await request.json().catch(() => null);
  if (typeof input?.email !== "string" || typeof input?.password !== "string") return fail(400, "OT_INVALID");
  const email = input.email.trim().toLowerCase();
  const password = input.password;
  if (email.length > 254 || !/^[^\s@]+@bidv\.com\.vn$/.test(email)
    || [...password].length < 6 || new TextEncoder().encode(password).length > 72) {
    return fail(400, "OT_INVALID");
  }
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return fail(503, "OT_INVITE_CONFIG");
  const admin = createClient(url, serviceKey, { auth });

  if (input.operation === "check") {
    const { data, error } = await admin.rpc("ot_check_temporary_password", { p_email: email, p_password: password });
    if (error) return databaseError(error);
    return reply(200, { requiresChange: data === true });
  }

  if (input.operation === "complete") {
    if (typeof input.currentPassword !== "string" || new TextEncoder().encode(input.currentPassword).length > 72
      || typeof input.employeeCode !== "string" || !/^[0-9]{1,8}$/.test(input.employeeCode)) return fail(400, "OT_INVALID");
    const { data, error } = await admin.rpc("ot_complete_setup", {
      p_email: email, p_current: input.currentPassword, p_password: password, p_code: input.employeeCode.padStart(8, "0"),
    });
    if (error) return databaseError(error);
    if (data !== "ok") return fail(data === "OT_PASSWORD_LIMIT" ? 429 : 400, data ?? "OT_INVALID");
    return reply(200, { changed: true });
  }

  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return fail(401, "OT_INVITE_AUTH");
  const multiple = input.operation === "create_with_projects";
  if ((!multiple && input.operation !== "create") || typeof input.fullName !== "string"
    || (input.unit != null && typeof input.unit !== "string")) return fail(400, "OT_INVALID");
  const project = input.project ?? null;
  const projects = input.projects;
  const fullName = input.fullName.trim();
  const unit = input.unit?.trim() ?? "";
  if (multiple) {
    if (!Array.isArray(projects) || projects.some(id => typeof id !== "string" || !uuid.test(id))) return fail(400, "OT_INVALID");
  } else if (project !== null && (typeof project !== "string" || !uuid.test(project))) return fail(400, "OT_INVALID");
  if ([...fullName].length < 2 || fullName.length > 200 || [...password].length < 12 || !/[a-z]/i.test(password) || !/[0-9]/.test(password) || unit.length > 250) return fail(400, "OT_INVALID");

  const caller = createClient(url, anonKey, {
    auth,
    global: { headers: { Authorization: "Bearer " + bearer[1] } },
  });
  const { data: identity, error: identityError } = await caller.auth.getUser(bearer[1]);
  if (identityError || !identity.user) return fail(401, "OT_INVITE_AUTH");

  const reserve = multiple ? "ot_reserve_provisioned_account_many" : "ot_reserve_provisioned_account";
  const { data: reservation, error: reserveError } = await caller.rpc(reserve, {
    p_email: email, p_name: fullName, p_employee_code: null,
    p_unit: unit, p_password: password,
    ...(multiple ? { p_projects: projects } : { p_project: project }),
  });
  if (multiple && reserveError?.code === "PGRST202") return fail(503, "OT_PROVISION_PROJECT_MIGRATION");
  if (reserveError) return databaseError(reserveError);
  let userId = reservation.user_id;
  if (!userId) {
    const { data, error } = await admin.auth.admin.createUser({
      email, email_confirm: true,
      password: "A9!" + crypto.randomUUID() + crypto.randomUUID().slice(0, 12),
      user_metadata: { full_name: fullName },
      app_metadata: { ot_provisioning: reservation.reservation_id },
    });
    if (error || !data.user) {
      if (error?.code === "email_exists" || error?.code === "user_already_exists") return fail(409, "OT_PROFILE_EXISTS");
      return fail(502, "OT_PROVISION_AUTH");
    }
    userId = data.user.id;
  }
  const { error } = await caller.rpc("ot_finalize_provisioned_account", {
    p_reservation: reservation.reservation_id, p_user: userId,
  });
  if (error) return databaseError(error);
  return reply(200, { created: true });
});
