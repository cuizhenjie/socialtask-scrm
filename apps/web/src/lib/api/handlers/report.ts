import { list, one, type Row } from "../db";
import { ApiError } from "../errors";
import { requireAdmin, type RequestUser } from "../context";
import type { Ctx } from "../dispatch";

function caller(ctx: Ctx): RequestUser {
  if (!ctx.user) throw new ApiError(401, "请先登录");
  return ctx.user;
}

function validateDate(value: string, message: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ApiError(400, message);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ApiError(400, message);
  }
  return value;
}

function optionalLong(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new ApiError(400, "参数有误");
  return parsed;
}

function shanghaiDateRange(fromDate: string | null, toDate: string | null, column: string): { sql: string; args: string[] } {
  let sql = "";
  const args: string[] = [];
  if (fromDate !== null) {
    sql += ` AND ${column}>=CAST(? AS timestamptz)`;
    args.push(`${fromDate}T00:00:00+08:00`);
  }
  if (toDate !== null) {
    sql += ` AND ${column}<(CAST(? AS timestamptz) + INTERVAL '1 day')`;
    args.push(`${toDate}T00:00:00+08:00`);
  }
  return { sql, args };
}

export async function ticketReport(ctx: Ctx): Promise<Row> {
  requireAdmin(caller(ctx));
  const from = ctx.query.get("from");
  const to = ctx.query.get("to");
  const group = ctx.query.get("group");
  const tagId = optionalLong(ctx.query.get("tagId"));
  const type = ctx.query.get("type");
  const status = ctx.query.get("status");
  const priority = ctx.query.get("priority");
  let fromDate: string | null = null;
  let toDate: string | null = null;
  if (from !== null && from.trim() !== "") {
    fromDate = validateDate(from.trim(), "开始日期格式应为 YYYY-MM-DD");
  }
  if (to !== null && to.trim() !== "") {
    toDate = validateDate(to.trim(), "结束日期格式应为 YYYY-MM-DD");
  }
  if (fromDate !== null && toDate !== null && fromDate > toDate) {
    throw new ApiError(400, "开始日期不能晚于结束日期");
  }

  const taskWindow = shanghaiDateRange(fromDate, toDate, "t.created_at");
  let where = " WHERE 1=1" + taskWindow.sql;
  const scope = ctx.query.get("scope");
  if (scope === "customers") where += " AND t.customer_id IS NOT NULL";
  const args: unknown[] = [...taskWindow.args];
  if (group !== null && group.trim() !== "") {
    where += " AND p.group_name=?";
    args.push(group);
  }
  if (tagId !== null) {
    where += " AND EXISTS(SELECT 1 FROM people_tag_links pl WHERE pl.person_id=p.id AND pl.tag_id=?)";
    args.push(tagId);
  }
  if (type !== null && type.trim() !== "") {
    where += " AND t.type=?";
    args.push(type);
  }
  if (status !== null && status.trim() !== "") {
    where += " AND t.status=?";
    args.push(status);
  }
  if (priority !== null && priority.trim() !== "") {
    where += " AND t.priority=?";
    args.push(priority);
  }

  const fromJoin = " FROM tasks t JOIN people p ON p.id=t.assignee_id LEFT JOIN task_sla s ON s.task_id=t.id";
  const base = fromJoin + where;
  const responseBreach =
    "(s.response_breached_at IS NOT NULL OR (s.paused_at IS NULL AND t.status NOT IN ('CANCELLED','STOPPED') AND s.first_response_at IS NULL AND s.response_due_at < now()))";
  const resolveBreach =
    "(s.resolution_breached_at IS NOT NULL OR (s.paused_at IS NULL AND t.status NOT IN ('CANCELLED','STOPPED') AND s.resolved_at IS NULL AND s.resolution_due_at < now()))";
  const metrics =
    "SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN t.status IN ('PENDING','REWORK') THEN 1 ELSE 0 END),0) AS pending," +
    "COALESCE(SUM(CASE WHEN t.status='SUBMITTED' THEN 1 ELSE 0 END),0) AS awaiting_review,COALESCE(SUM(CASE WHEN t.status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed," +
    "COALESCE(SUM(CASE WHEN t.status IN ('CANCELLED','STOPPED') THEN 1 ELSE 0 END),0) AS stopped," +
    "COALESCE(SUM(CASE WHEN s.paused_at IS NOT NULL AND t.status NOT IN ('COMPLETED','CANCELLED','STOPPED') THEN 1 ELSE 0 END),0) AS sla_paused," +
    "COALESCE(SUM(CASE WHEN t.overdue_at IS NOT NULL OR (t.due_at<now() AND t.status IN ('PENDING','REWORK')) THEN 1 ELSE 0 END),0) AS deadline_overdue," +
    "COALESCE(SUM(CASE WHEN " + responseBreach + " THEN 1 ELSE 0 END),0) AS response_breached," +
    "COALESCE(SUM(CASE WHEN " + resolveBreach + " THEN 1 ELSE 0 END),0) AS resolution_breached," +
    "COALESCE(SUM(CASE WHEN t.status='COMPLETED' AND s.resolved_at<=s.resolution_due_at THEN 1 ELSE 0 END),0) AS resolution_sla_met," +
    "ROUND(AVG(CASE WHEN s.resolved_at IS NOT NULL THEN EXTRACT(EPOCH FROM (s.resolved_at - t.created_at))/60 END)::numeric,1) AS avg_resolution_minutes" +
    base;

  const summary = await one(metrics, ...args);
  const dimensionHead = (dimension: string) =>
    `SELECT ${dimension} AS dimension,COUNT(*) AS total,COALESCE(SUM(CASE WHEN t.status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed,COALESCE(SUM(CASE WHEN ${resolveBreach} THEN 1 ELSE 0 END),0) AS sla_breached`;
  const byStatus = await list(
    dimensionHead("t.status") + base + " GROUP BY t.status ORDER BY total DESC LIMIT 100",
    ...args,
  );
  const byType = await list(
    dimensionHead("t.type") + base + " GROUP BY t.type ORDER BY total DESC LIMIT 100",
    ...args,
  );
  const byGroup = await list(
    dimensionHead("p.group_name") + base + " GROUP BY p.group_name ORDER BY total DESC LIMIT 100",
    ...args,
  );
  const byPriority = await list(
    dimensionHead("t.priority") + base + " GROUP BY t.priority ORDER BY total DESC LIMIT 100",
    ...args,
  );
  const byTag = await list(
    "SELECT tg.id AS tag_id,tg.name AS dimension,COUNT(*) AS total," +
      "COALESCE(SUM(CASE WHEN t.status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed," +
      `COALESCE(SUM(CASE WHEN ${resolveBreach} THEN 1 ELSE 0 END),0) AS sla_breached` +
      fromJoin +
      " JOIN people_tag_links ptl ON ptl.person_id=p.id JOIN tags tg ON tg.id=ptl.tag_id" +
      where +
      " GROUP BY tg.id,tg.name ORDER BY total DESC LIMIT 100",
    ...args,
  );
  const byAssignee = await list(
    "SELECT p.id AS person_id,p.name,p.person_no,p.group_name,COUNT(*) AS total,COALESCE(SUM(CASE WHEN t.status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed,COALESCE(SUM(CASE WHEN " +
      resolveBreach +
      " THEN 1 ELSE 0 END),0) AS sla_breached" +
      base +
      " GROUP BY p.id,p.name,p.person_no,p.group_name ORDER BY total DESC LIMIT 100",
    ...args,
  );
  const daily = await list(
    "SELECT TO_CHAR(t.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day,COUNT(*) AS created,COALESCE(SUM(CASE WHEN t.status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed" +
      base +
      " GROUP BY TO_CHAR(t.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') ORDER BY day DESC LIMIT 60",
    ...args,
  );

  const delivery = await list(
    "SELECT CASE WHEN r.delivery_state='WAITING_MEMBER' AND d.stop_state='ACCEPTED' THEN 'VERIFY_STOP_RECEIPT' ELSE r.delivery_state END AS dimension,COUNT(*) AS total,COUNT(*) FILTER (WHERE t.status='COMPLETED') AS completed"
      + fromJoin + " JOIN customer_ticket_recipients r ON r.task_id=t.id JOIN customer_ticket_sends d ON d.id=r.send_id" + where + " GROUP BY 1 ORDER BY total DESC",
    ...args,
  );

  const pbWindow = shanghaiDateRange(fromDate, toDate, "pb.created_at");
  const wWindow = shanghaiDateRange(fromDate, toDate, "w.created_at");
  const cmWindow = shanghaiDateRange(fromDate, toDate, "cm.created_at");
  const cWindow = shanghaiDateRange(fromDate, toDate, "c.created_at");

  const funnelCounts = await one(
    `SELECT` +
      ` (SELECT COUNT(*) FROM publish_batches pb WHERE 1=1${pbWindow.sql}) AS batches,` +
      ` (SELECT COUNT(*) FROM works w WHERE 1=1${wWindow.sql}) AS works,` +
      ` (SELECT COUNT(*) FROM works w WHERE w.verify_status='VERIFIED'${wWindow.sql}) AS verified_works,` +
      ` (SELECT COUNT(*) FROM comments cm WHERE 1=1${cmWindow.sql}) AS comments`,
    ...pbWindow.args,
    ...wWindow.args,
    ...wWindow.args,
    ...cmWindow.args,
  );
  const customerCounts = await one(
    `SELECT COUNT(*) AS customers_total,` +
      ` COALESCE(SUM(CASE WHEN c.contact_allowed THEN 1 ELSE 0 END),0) AS customers_contact_allowed,` +
      ` COALESCE(SUM(CASE WHEN c.status='RESPONDED' THEN 1 ELSE 0 END),0) AS customers_responded,` +
      ` COALESCE(SUM(CASE WHEN c.status='REFUSED' THEN 1 ELSE 0 END),0) AS customers_refused,` +
      ` COALESCE(SUM(CASE WHEN c.status IN ('FOLLOWUP','FOLLOWUP_PENDING') THEN 1 ELSE 0 END),0) AS customers_followup` +
      ` FROM customers c WHERE 1=1${cWindow.sql}`,
    ...cWindow.args,
  );
  const byCustomerSegment = await list(
    `SELECT COALESCE(cs.name,'未分组') AS dimension,COUNT(*) AS total,` +
      ` COALESCE(SUM(CASE WHEN c.contact_allowed THEN 1 ELSE 0 END),0) AS contact_allowed,` +
      ` COALESCE(SUM(CASE WHEN c.status='RESPONDED' THEN 1 ELSE 0 END),0) AS responded,` +
      ` COALESCE(SUM(CASE WHEN c.status='REFUSED' THEN 1 ELSE 0 END),0) AS refused,` +
      ` COALESCE(SUM(CASE WHEN c.status IN ('FOLLOWUP','FOLLOWUP_PENDING') THEN 1 ELSE 0 END),0) AS followup` +
      ` FROM customers c LEFT JOIN customer_segments cs ON cs.id=c.segment_id WHERE 1=1${cWindow.sql}` +
      ` GROUP BY cs.name ORDER BY total DESC LIMIT 50`,
    ...cWindow.args,
  );

  return {
    summary,
    by_customer_delivery: delivery,
    by_status: byStatus,
    by_type: byType,
    by_group: byGroup,
    by_priority: byPriority,
    by_tag: byTag,
    by_assignee: byAssignee,
    daily,
    crm_funnel: {
      batches: Number(funnelCounts.batches ?? 0),
      works: Number(funnelCounts.works ?? 0),
      verified_works: Number(funnelCounts.verified_works ?? 0),
      comments: Number(funnelCounts.comments ?? 0),
      customers_total: Number(customerCounts.customers_total ?? 0),
      customers_contact_allowed: Number(customerCounts.customers_contact_allowed ?? 0),
      customers_responded: Number(customerCounts.customers_responded ?? 0),
      customers_refused: Number(customerCounts.customers_refused ?? 0),
      customers_followup: Number(customerCounts.customers_followup ?? 0),
      by_customer_segment: byCustomerSegment,
    },
    filters: {
      time_basis: "created_at Asia/Shanghai",
      scope: scope === "customers" ? "customers" : "all ticket types",
      sla_definition: "review-approved completion",
    },
  };
}
