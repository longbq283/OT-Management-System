import assert from "node:assert/strict";

Deno.test("Provisioning checks admin scope, ignores user-supplied codes, and verifies setup independently", async () => {
  const origin = "https://longbq283.github.io";
  const env: Record<string, string> = {
    SUPABASE_URL: "https://example.invalid",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
  };
  let handle!: (request: Request) => Promise<Response>;
  Object.assign(Deno.env, { get: (key: string) => env[key] });
  Object.assign(Deno, {
    serve: (callback: typeof handle) => handle = callback,
  });
  let creates = 0;
  let deny = true;
  const intercept = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const path = String(input).split("/").at(-1);
    const args = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const auth = new Headers(init?.headers).get("Authorization");
    if (path === "user") return Response.json({ id: "admin" });
    if (path === "ot_reserve_provisioned_account_many") {
      assert.equal(auth, "Bearer manager");
      assert.equal(args.p_employee_code, null);
      assert.equal(args.p_password, "123456");
      if (deny) {
        return Response.json({ code: "42501", message: "denied" }, {
          status: 403,
        });
      }
      return Response.json({ reservation_id: "reserved" });
    }
    if (path === "users") {
      assert.equal(auth, "Bearer service");
      assert.notEqual(args.password, "123456");
      assert.equal(args.app_metadata.ot_provisioning, "reserved");
      assert.equal(args.user_metadata.employee_code, undefined);
      creates++;
      return Response.json({ id: "person" });
    }
    if (path === "ot_finalize_provisioned_account") {
      assert.equal(auth, "Bearer manager");
      assert.equal(args.p_user, "person");
      return new Response(null, { status: 204 });
    }
    if (path === "ot_complete_setup") {
      assert.equal(auth, "Bearer service");
      assert.equal(args.p_code, "00000011");
      return Response.json(
        args.p_current === "123456" ? "ok" : "OT_BAD_CREDENTIALS",
      );
    }
    throw Error("Unexpected call " + path);
  };
  globalThis.fetch = intercept as typeof fetch;
  await import("../../supabase/functions/ot-provision-user/index.ts");
  const post = (body: object, manager = false) =>
    handle(
      new Request(origin, {
        method: "POST",
        headers: {
          origin,
          ...(manager ? { Authorization: "Bearer manager" } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  const email = "qa@bidv.com.vn";
  const add = {
    operation: "create_with_projects",
    fullName: "Test user",
    email,
    password: "123456",
    projects: ["10000000-0000-0000-0000-000000000001"],
  };
  assert.equal((await post(add)).status, 401);
  assert.equal((await post(add, true)).status, 403);
  assert.equal(creates, 0);
  deny = false;
  assert.equal((await post({ ...add, password: "12345" }, true)).status, 400);
  assert.equal((await post(add, true)).status, 200);
  assert.equal(creates, 1);
  const setup = {
    operation: "complete",
    email,
    password: "654321",
    currentPassword: "123456",
  };
  assert.equal((await post(setup)).status, 400);
  const complete = { ...setup, employeeCode: "00000011" };
  assert.equal(
    (await post({ ...complete, currentPassword: "incorrect" })).status,
    400,
  );
  for (const employeeCode of ["0011", "00011", "00000011"]) {
    assert.deepEqual(await (await post({ ...setup, employeeCode })).json(), {
      changed: true,
    });
  }
  for (const employeeCode of ["", "000000011", "0000ABCD"]) {
    assert.equal((await post({ ...setup, employeeCode })).status, 400);
  }
});
