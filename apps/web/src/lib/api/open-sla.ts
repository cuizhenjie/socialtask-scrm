// The dashboard and its drill-down use the same definition of a currently overdue clock.
export const openSlaOverdueSql = `t.status IN ('PENDING','REWORK','SUBMITTED') AND s.paused_at IS NULL
  AND ((s.first_response_at IS NULL AND s.response_due_at<now()) OR (s.resolved_at IS NULL AND s.resolution_due_at<now()))`;
