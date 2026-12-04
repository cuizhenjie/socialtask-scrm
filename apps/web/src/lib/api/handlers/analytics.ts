import {openSlaOverdueSql} from "../open-sla";
import {list,one,type Row} from "../db";
import {ApiError} from "../errors";
import {requireAdmin} from "../context";
import type {Ctx} from "../dispatch";

export async function dashboard(ctx: Ctx): Promise<Row> {
  if (!ctx.user) throw new ApiError(401,"请先登录");
  requireAdmin(ctx.user);
  const customerScope=ctx.query.get("scope")==="customers";
  const where=customerScope?" WHERE t.customer_id IS NOT NULL":"";
  const [counts,byType,recent,board]=await Promise.all([
    one(`SELECT count(*)::int AS total_tasks,
      count(*) FILTER (WHERE t.status IN ('PENDING','REWORK'))::int AS pending,
      count(*) FILTER (WHERE t.status='SUBMITTED')::int AS need_review,
      count(*) FILTER (WHERE t.status='COMPLETED')::int AS completed,
      count(*) FILTER (WHERE t.status='PAUSED')::int AS paused,
      count(*) FILTER (WHERE t.status='STOPPED')::int AS stopped,
      count(*) FILTER (WHERE t.status='CANCELLED')::int AS cancelled,
      count(*) FILTER (WHERE t.overdue_at IS NOT NULL OR (t.due_at<now() AND t.status IN ('PENDING','REWORK')))::int AS overdue,
      count(*) FILTER (WHERE ${openSlaOverdueSql})::int AS open_sla_overdue,
      (SELECT count(*)::int FROM customers WHERE status<>'MERGED') AS customers,
      (SELECT count(*)::int FROM works) AS works,
      (SELECT count(*)::int FROM people) AS people
      FROM tasks t LEFT JOIN task_sla s ON s.task_id=t.id` + where),
    list("SELECT type,COUNT(*) total,COUNT(*) FILTER (WHERE status='COMPLETED') done FROM tasks t" + where + " GROUP BY type"),
    list("SELECT t.id,t.task_no,t.title,t.type,t.status,t.due_at,p.name AS assignee_name FROM tasks t JOIN people p ON p.id=t.assignee_id" + where + " ORDER BY t.id DESC LIMIT 12"),
    list(`SELECT id,task_no,title,status,priority,due_at,assignee_name,customer_name,customer_id,column_total FROM (
      SELECT t.id,t.task_no,t.title,t.status,t.priority,t.due_at,p.name AS assignee_name,c.nickname AS customer_name,t.customer_id,
        count(*) OVER (PARTITION BY t.status)::int AS column_total,
        row_number() OVER (PARTITION BY t.status ORDER BY
          CASE WHEN t.status<>'COMPLETED' THEN t.due_at END ASC, t.updated_at DESC,t.id DESC) AS position
      FROM tasks t JOIN people p ON p.id=t.assignee_id LEFT JOIN customers c ON c.id=t.customer_id
      WHERE t.status IN ('PENDING','REWORK','SUBMITTED','COMPLETED') ${customerScope?'AND t.customer_id IS NOT NULL':''}
    ) ranked WHERE position<=4 ORDER BY status,position`),
  ]);
  return {...counts,by_type:byType,recent_tasks:recent,board};
}
