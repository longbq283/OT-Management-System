import { createClient } from "npm:@supabase/supabase-js@2.107.0";
import nodemailer from "npm:nodemailer@10.6.6";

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
  const gmailUser = Deno.env.get("OT_GMAIL_USER")?.trim();
  const gmailPassword = Deno.env.get("OT_GMAIL_APP_PASSWORD")?.replace(/\s+/g, "");
  const gmailSelected = Boolean(gmailUser || gmailPassword);
  if (!service || (gmailSelected ? !gmailUser || !gmailPassword : !apiKey || !from)) return reply(200, { count, email: "unconfigured" });

  const server = createClient(url, service, { auth });
  const { data, error: recipientsError } = await server.rpc("ot_approval_reminder_recipients", scope);
  if (recipientsError) return reply(200, { count, email: "failed" });

  const recipients = (data ?? []) as Recipient[];
  const period = p_month === null ? String(p_year) : p_month + "/" + p_year;
  const bucket = Math.floor(Date.now() / (30 * 60 * 1000));
  const transport = gmailUser && gmailPassword ? nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: gmailUser, pass: gmailPassword },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    disableFileAccess: true,
    disableUrlAccess: true,
  }) : null;
  const results = await Promise.all(recipients.map(async recipient => {
    const key = ["ot", p_project.toLowerCase(), p_group, p_year, p_month ?? "year", recipient.recipient_id, bucket].join("-");
    const subject = "Nhắc duyệt OT · " + recipient.project_code + " · " + period;
    const text = "Nhóm " + recipient.group_name + " có bảng OT đang chờ bạn duyệt cho kỳ " + period + ".\n\n" +
      "Mở ứng dụng, vào Duyệt bảng chấm OT và chọn dự án " + recipient.project_code + " cùng kỳ tương ứng.\n" +
      origin + "/OT-Management-System/kiem-tra-tai-khoan.html#nhap-ot";

    if (transport) {
      const claim = await server.rpc("ot_claim_approval_email", { p_key: key });
      if (claim.error) return "failed";
      if (!claim.data) return "skipped";
      try {
        const info = await transport.sendMail({
          from: { name: "OT Management System", address: gmailUser! }, to: recipient.email, subject, text,
        });
        return info.accepted.length ? "sent" : "failed";
      } catch (error) {
        const smtpError = error as { code?: string; responseCode?: number };
        // A negative SMTP response or an authentication failure means Gmail did not accept the message.
        if (smtpError.code === "EAUTH" || (smtpError.responseCode ?? 0) >= 400) {
          await server.rpc("ot_claim_approval_email", { p_key: key, p_release: true });
        }
        return smtpError.code === "EAUTH" ? "auth_failed" : "failed";
      }
    }

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: "Bearer " + apiKey,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ from, to: [recipient.email], subject, text }),
      });
      await response.body?.cancel();
      return response.ok ? "sent" : "failed";
    } catch {
      return "failed";
    }
  }));
  return reply(200, {
    count,
    email: results.includes("auth_failed") ? "gmail_auth_failed" : "attempted",
    sent: results.filter(result => result === "sent").length,
    skipped: results.filter(result => result === "skipped").length,
    recipients: recipients.length,
  });
});
