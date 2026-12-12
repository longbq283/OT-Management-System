import { createClient } from "npm:@supabase/supabase-js@2.107.0";

const origin = "https://longbq283.github.io";
const headers = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const auth = { persistSession: false, autoRefreshToken: false };
const reply = (status: number, data: Record<string, unknown>) => Response.json(data, { status, headers });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Recipient = { recipient_id: string; email: string; project_code: string; group_name: string };

Deno.serve(async request => {
  if (request.headers.get("origin") !== origin) return reply(403, { code: "42501" });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, { code: "OT_INVALID" });

  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return reply(401, { code: "42501" });
  const body = await request.json().catch(() => null);
  const { p_project, p_group, p_year, p_month, p_project_role } = body ?? {};
  if (typeof p_project !== "string" || !uuid.test(p_project) ||
      typeof p_group !== "string" || !/^[1-9]\d{0,18}$/.test(p_group) ||
      !Number.isInteger(p_year) || p_year < 2000 || p_year > 2100 ||
      (p_month !== null && (!Number.isInteger(p_month) || p_month < 1 || p_month > 12)) ||
      typeof p_project_role !== "boolean") return reply(400, { code: "OT_INVALID" });

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anon) return reply(503, { code: "OT_REMINDER_UNAVAILABLE" });
  const caller = createClient(url, anon, { auth, global: { headers: { Authorization: "Bearer " + bearer[1] } } });
  const { error: identityError } = await caller.auth.getUser(bearer[1]);
  if (identityError) return reply(401, { code: "42501" });

  const scope = { p_project, p_group, p_year, p_month };
  const { data: count, error } = await caller.rpc("ot_remind_approval_group", { ...scope, p_project_role });
  if (error) return reply(error.code === "42501" ? 403 : 400, {
    code: error.code === "42501" ? "42501" : "OT_INVALID",
  });
  if (!count) return reply(200, { count: 0 });

  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("OT_APPROVAL_EMAIL_FROM");
  if (!service || !apiKey || !from) return reply(200, { count, email: "unconfigured" });

  const server = createClient(url, service, { auth });
  const { data, error: recipientsError } = await server.rpc("ot_approval_reminder_recipients", scope);
  if (recipientsError) return reply(200, { count, email: "failed" });

  const recipients = (data ?? []) as Recipient[];
  const period = p_month === null ? String(p_year) : p_month + "/" + p_year;
  const bucket = Math.floor(Date.now() / (30 * 60 * 1000));
  const sent = await Promise.all(recipients.map(async recipient => {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: "Bearer " + apiKey,
          "Content-Type": "application/json",
          "Idempotency-Key": ["ot", p_project, p_group, p_year, p_month ?? "year", recipient.recipient_id, bucket].join("-"),
        },
        body: JSON.stringify({
          from, to: [recipient.email],
          subject: "Nhắc duyệt OT · " + recipient.project_code + " · " + period,
          text: "Nhóm " + recipient.group_name + " có bảng OT đang chờ bạn duyệt cho kỳ " + period + ".\n\n" +
            "Mở ứng dụng, vào Duyệt bảng chấm OT và chọn dự án " + recipient.project_code + " cùng kỳ tương ứng.\n" +
            origin + "/OT-Management-System/kiem-tra-tai-khoan.html#nhap-ot",
        }),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }));
  return reply(200, { count, email: "attempted", sent: sent.filter(Boolean).length, recipients: recipients.length });
});
