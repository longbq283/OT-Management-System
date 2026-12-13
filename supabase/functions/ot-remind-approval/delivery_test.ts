import assert from "node:assert/strict";
import { deliver } from "./delivery.ts";

const scope = {
  p_project: "11111111-1111-1111-1111-111111111111",
  p_group: "11",
  p_year: 2026,
  p_month: null,
};
const recipient = {
  recipient_id: "fixture",
  email: "silent@example.invalid",
  project_code: "A",
  group_name: "T",
};
const origin = "https://longbq283.github.io";
Deno.test("Only claimed periods enter the navigation URL. No recipient or credentials", async () => {
  const result = await deliver(origin, scope, recipient, {
    async reserve(args) {
      assert.equal(args.p_recipient, recipient.recipient_id);
      return { attempt: "private", claimed: 2, months: [11, 10], skipped: 1 };
    },
    async send({ subject, text }) {
      assert.equal(subject, "Nhắc duyệt OT · A · 10/2026, 11/2026");
      const link = new URL(text.split("\n").at(-1)!);
      assert.equal(link.origin, origin);
      assert.equal(link.hash, "#duyet-ot?project=" + scope.p_project + "&group=11&year=2026&months=10%2C11");
      return "sent";
    },
    async finish(attempt, outcome) {
      assert.equal(attempt, "private");
      assert.equal(outcome, "sent");
    },
  });
  assert.equal(result.outcome, "sent");
  assert.equal(result.skipped, 1);
  assert.equal(result.recorded, true);
});
Deno.test("Duplicate claim sends no email", async () => {
  let sends = 0;
  const result = await deliver(origin, scope, recipient, {
    async reserve() {
      return { attempt: "duplicate", claimed: 0, months: [], skipped: 1 };
    },
    async send() {
      sends++;
      return "sent";
    },
    async finish() {
      sends++;
    },
  });
  assert.equal(sends, 0);
  assert.equal(result.outcome, "skipped");
});
for (
  const [error, expected] of [[{ code: "EAUTH" }, "failed"], [{ responseCode: 550 }, "failed"], [{
    code: "ETIMEDOUT",
  }, "unknown"]] as const
) {
  Deno.test("SMTP " + JSON.stringify(error) + " -> " + expected, async () => {
    let stored;
    const result = await deliver(origin, scope, recipient, {
      async reserve() {
        return { attempt: "one", request: "7", claimed: 1, months: [12], skipped: 0 };
      },
      async send({ text }) {
        assert.ok(text.endsWith("months=12&request=7"));
        throw error;
      },
      async finish(_, outcome) {
        stored = outcome;
      },
    });
    assert.equal(stored, expected);
    assert.equal(result.outcome, expected);
  });
}
