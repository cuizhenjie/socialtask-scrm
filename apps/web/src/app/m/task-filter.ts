export type TaskFilter = "ALL" | "PENDING" | "SUBMITTED" | "COMPLETED";

export function readTaskFilter(search: string): TaskFilter {
  const value = new URLSearchParams(search).get("filter");
  return value === "PENDING" || value === "SUBMITTED" || value === "COMPLETED" ? value : "ALL";
}

export function filterQuery(filter: TaskFilter) {
  return filter === "ALL" ? "" : "?filter=" + filter;
}
