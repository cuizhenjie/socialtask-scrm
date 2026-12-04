"use client";
import { useEffect, useRef, useState } from "react";
import { Building2, ChevronLeft, ChevronRight, RefreshCcw } from "lucide-react";
import { api, formatDate, jsonPost, type RecordRow } from "@/lib/api";

type Progress = { runId: string; status: string; pages: number; processed: number; total: number; result: Record<string, number>; error?: string; updatedAt: string };
type Scope = "organization" | "customers";

export function WecomSync({ scope, onComplete }: {scope: Scope; onComplete: () => void}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(false);
  const started = useRef(false);
  const path = "wecom/directory/" + scope + "/sync";
  useEffect(() => {
    live.current = true;
    api<Progress | null>(path).then(value => { if (live.current && !started.current) setProgress(value); })
      .catch((e: Error) => { if (live.current && !started.current) setError(e.message); });
    return () => { live.current = false; };
  }, [path]);
  async function sync() {
    if (busy) return;
    started.current = true;
    setBusy(true);
    setError("");
    try {
      let runId: string | undefined;
      while (live.current) {
        const step: Progress = await jsonPost(path, runId ? { runId } : {});
        if (!live.current) return;
        setProgress(step);
        if (step.status === "FAILED") throw new Error(step.error || "同步未完成");
        if (step.status === "COMPLETE") { onComplete(); break; }
        runId = step.runId;
      }
    } catch (e) {
      if (live.current) setError((e as Error).message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  let state = "读取应用可见范围";
  if (progress?.status === "COMPLETE") {
    const counts = progress.result;
    const label = scope === "organization" ? `${counts.department || 0} 个部门 · ${counts.member || 0} 名成员` : `${counts.customer || 0} 位客户 · ${counts.follower || 0} 条跟进关系`;
    state = `${label} · ${formatDate(progress.updatedAt)}`;
  } else if (progress?.status === "RUNNING") {
    state = `${busy ? "同步中" : "可继续同步"} · 已处理 ${progress.processed} / ${progress.total} ${scope === "organization" ? "个部门" : "名跟进成员"}`;
  }
  const failure = error || (progress?.status === "FAILED" ? progress.error : "");
  return <div className="wecom-sync-control">
    <button type="button" className="btn btn-primary" disabled={busy} onClick={sync}><RefreshCcw size={15}/>{busy ? "同步中…" : scope === "organization" ? "同步企微组织" : "同步企微客户"}</button>
    <small className="muted" role="status">{failure ? "上次完整数据已保留" : state}</small>
    {failure && <p role="alert" className="inline-error">{failure}</p>}
  </div>;
}

export function DirectoryPages({ page, size, rows, onPage }: {page: number; size: number; rows: RecordRow[]; onPage: (page: number) => void}) {
  const total = rows.length ? Number(rows[0].total_count ?? rows.length) : 0;
  if (page === 1 && total <= size) return null;
  return <nav aria-label="列表分页" className="inline-actions">
    <button type="button" className="btn btn-sm" disabled={page === 1} onClick={() => onPage(page - 1)}><ChevronLeft size={14}/>上一页</button>
    <span className="muted">第 {page} 页{total > 0 && ` · 共 ${total} 条`}</span>
    <button type="button" className="btn btn-sm" disabled={page * size >= total} onClick={() => onPage(page + 1)}>下一页<ChevronRight size={14}/></button>
  </nav>;
}

export function DepartmentTree({ rows, selected, onSelect }: {rows: RecordRow[]; selected: string; onSelect: (id: string) => void}) {
  if (!rows.length) return null;
  const byParent = new Map<string, RecordRow[]>();
  const ids = new Set(rows.map(row => String(row.id)));
  rows.forEach(row => {
    const parent = ids.has(String(row.parent_id)) && String(row.parent_id) !== String(row.id) ? String(row.parent_id) : "";
    byParent.set(parent, [...(byParent.get(parent) || []), row]);
  });
  function branch(parent: string, parents: Set<string>): React.ReactNode {
    const children = byParent.get(parent);
    if (!children) return null;
    return <ul>{children.map(row => {
      const key = String(row.id);
      if (parents.has(key)) return null;
      return <li key={key}><button type="button" aria-pressed={selected === key} className={selected === key ? "btn btn-sm" : "btn-link"} onClick={() => onSelect(key)}>
        <Building2 size={14}/>{String(row.name)} <span className="muted">({Number(row.member_count)})</span>
      </button>{branch(key,new Set([...parents,key]))}</li>;
    })}</ul>;
  }
  return <details className="org-department-tree" open><summary>组织架构 · {rows.length} 个部门</summary>
    <button className="btn-link" aria-pressed={!selected} onClick={() => onSelect("")}>全部成员</button>{branch("", new Set())}</details>;
}
