type Recipient = { recipient_id: string; email: string; project_code: string; group_name: string };
type Scope = { p_project: string; p_group: string; p_year: number; p_month: number | null };
type Claim = { request?: string; attempt: string; months: number[]; claimed: number; skipped: number };
type Outcome = "sent" | "failed" | "unknown";
type Services = {
  reserve: (args: Scope & { p_recipient: string }) => Promise<Claim>;
  finish: (attempt: string, outcome: Outcome) => Promise<void>;
  send: (message: { to: string; subject: string; text: string; key: string }) => Promise<Outcome>;
};

export async function deliver(origin: string, scope: Scope, recipient: Recipient, services: Services) {
  let claim: Claim;
  try {
    claim = await services.reserve({ ...scope, p_recipient: recipient.recipient_id });
  } catch {
    return { outcome: "failed", skipped: 0 };
  }
  if (!claim.claimed) return { outcome: "skipped", skipped: claim.skipped };
  const months = claim.months.sort((a, b) => a - b);
  const period = months.map(month => month + "/" + scope.p_year).join(", ");
  const query = new URLSearchParams({
    project: scope.p_project, group: scope.p_group, year: String(scope.p_year), months: months.join(","),
  });
  if (claim.request) query.set("request", claim.request);
  const link = origin + "/OT-Management-System/kiem-tra-tai-khoan.html#duyet-ot?" + query;
  const subject = "Nhắc duyệt OT · " + recipient.project_code + " · " + period;
  const text = "Nhóm " + recipient.group_name + " có " + claim.claimed + " bảng OT chờ duyệt tại dự án " +
    recipient.project_code + " · " + period + ".\n\nMở Duyệt bảng chấm OT\n" + link;
  let outcome: Outcome;
  let authFailed = false;
  try {
    outcome = await services.send({ to: recipient.email, subject, text, key: claim.attempt });
  } catch (error) {
    const smtp = error as { code?: string; responseCode?: number };
    authFailed = smtp.code === "EAUTH";
    outcome = authFailed || (smtp.responseCode ?? 0) >= 400 ? "failed" : "unknown";
  }
  // A lost acknowledgement from the database must never trigger another send.
  const recorded = await services.finish(claim.attempt, outcome).then(() => true, () => false);
  return { outcome, skipped: claim.skipped, authFailed, recorded };
}
