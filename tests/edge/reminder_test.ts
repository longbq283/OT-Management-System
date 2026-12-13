import assert from "node:assert/strict";
import mailer from "npm:nodemailer@10.6.6";
// Isolated Deno process with no network or environment permissions.
Deno.test("Full Edge handler with mocked Supabase and Gmail", async () => {
  const project = "10000000-0000-0000-0000-000000000001";
  const origin = "https://longbq283.github.io";
  const cli = {
    SUPABASE_URL: "https://test.invalid",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    OT_GMAIL_USER: "sender@example.invalid",
    OT_GMAIL_APP_PASSWORD: "fixture",
  };
  const handlers: ((r: Request) => Promise<Response>)[] = [];
  const out: string[] = [];
  let denied = false, reminded = 0;
  let outcome = "accept";
  let held = new Set<number>();
  let last: number[] = [];
  Object.assign(Deno.env, { get: (name: keyof typeof cli) => cli[name] });
  Object.assign(Deno, { serve: (h: (r: Request) => Promise<Response>) => handlers.push(h) });
  Object.assign(mailer, {
    createTransport: (options: { host: string }) => {
      assert.equal(options.host, "smtp.gmail.com");
      return {
        sendMail: async (m: { text: string; to: string }) => {
          if (outcome === "fail") throw { responseCode: 550 };
          if (outcome === "timeout") throw { code: "ETIMEDOUT" };
          out.push(m.text);
          return { accepted: [m.to] };
        },
      };
    },
  });
  const intercept = async (input: string | Request | URL, init?: RequestInit) => {
    const path = String(input).split("/").at(-1);
    const params = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    if (path === "user") return Response.json({ id: "fixture" });
    if (path === "ot_remind_approval_group") {
      if (denied) return Response.json({ code: "42501", message: "denied" }, { status: 403 });
      reminded++;
      return Response.json(params.p_month === null ? 2 : 1);
    }
    if (path === "ot_approval_reminder_recipients") {
      return Response.json([{
        recipient_id: "reviewer",
        project_code: "A",
        group_name: "Test",
        email: "check@example.invalid",
      }]);
    }
    if (path === "ot_reserve_delivery") {
      const wanted = params.p_month === null ? [11, 12] : [params.p_month];
      const months = wanted.filter((m) => !held.has(m));
      last = months;
      months.forEach((m) => held.add(m));
      return Response.json({
        months,
        attempt: "batch",
        claimed: months.length,
        skipped: wanted.length - months.length,
      });
    }
    if (path === "ot_finish_delivery") {
      if (params.p_outcome === "failed") last.forEach((m) => held.delete(m));
      return new Response(null, { status: 204 });
    }
    throw Error("unmocked");
  };
  Object.assign(globalThis, { fetch: intercept });
  await import("../../supabase/functions/ot-remind-approval/index.ts");
  const run = (p_month: number | null) =>
    handlers[0](
      new Request("https://test.invalid", {
        method: "POST",
        headers: { origin, authorization: "Bearer fixture" },
        body: JSON.stringify({
          p_project: project,
          p_group: "11",
          p_year: 2026,
          p_month,
          p_project_role: true,
        }),
      }),
    );
  denied = true;
  assert.equal((await run(12)).status, 403);
  denied = false;
  assert.equal((await (await run(12)).json()).sent, 1);
  assert.equal((await (await run(null)).json()).skipped, 1);
  assert.equal(out.length, 2);
  assert.ok(out[0].includes("months=12"));
  assert.ok(out[1].includes("months=11") && !out[1].includes("months=12"));
  outcome = "fail";
  assert.equal((await (await run(10)).json()).failed, 1);
  outcome = "accept";
  assert.equal((await (await run(10)).json()).sent, 1);
  outcome = "timeout";
  assert.equal((await (await run(9)).json()).unknown, 1);
  assert.equal((await (await run(9)).json()).skipped, 1);
  assert.equal(reminded, 6);
});
