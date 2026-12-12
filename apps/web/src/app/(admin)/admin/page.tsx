"use client";

import {useEffect, useRef, useState} from "react";
import Link from "next/link";
import {
  ArrowUpRight, BarChart3, CheckCircle2, ChevronRight, ClipboardList, Clock3, ContactRound,
  Inbox, MessageCircle, MessageSquareText, RefreshCcw, Timer, UserRound, UsersRound,
} from "lucide-react";
import {api, display, formatDate} from "@/lib/api";
import {PageFrame, SummaryBand} from "@/components/DesignSystem";
import {Feedback, PageHeading} from "@/components/Ui";
import styles from "./board.module.css";

const columns = [
  ["PENDING", "待处理"], ["REWORK", "需返工"], ["SUBMITTED", "待审核"], ["COMPLETED", "已完成"],
] as const;
type Scope = "customers" | "all";
type Ticket = {
  id: number;
  status: typeof columns[number][0];
  title: string;
  task_no: string;
  priority: string;
  customer_name: string | null;
  assignee_name: string;
  due_at: string;
  column_total: number;
};
type Dashboard = {
  customers: number;
  total_tasks: number;
  completed: number;
  paused: number;
  stopped: number;
  cancelled: number;
  open_sla_overdue: number;
  board: Ticket[];
};

function TicketCard({ticket}: {ticket: Ticket}) {
  return <Link className={styles.card} href={"/admin/tasks?task=" + ticket.id}>
    <div className={styles.reference}>
      <small>{ticket.task_no}</small>
      {ticket.priority !== "NORMAL" && <span data-priority={ticket.priority}>{display(ticket.priority)}</span>}
    </div>
    <strong>{ticket.title}</strong>
    {ticket.customer_name && <div className={styles.identity}>
      <ContactRound size={14} aria-hidden="true"/>客户 · {ticket.customer_name}
    </div>}
    <div className={styles.identity}><UserRound size={14} aria-hidden="true"/>执行人 · {ticket.assignee_name}</div>
    <div className={styles.deadline}><Clock3 size={13} aria-hidden="true"/>截止 {formatDate(ticket.due_at)}</div>
  </Link>;
}

export default function Overview() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<Scope>("customers");
  const request = useRef<AbortController | null>(null);

  async function load(nextScope: Scope) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const snapshot = await api<Dashboard>(nextScope === "customers" ? "dashboard?scope=customers" : "dashboard", {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setData(snapshot);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const initial = new URLSearchParams(window.location.search).get("scope") === "all" ? "all" : "customers";
    setScope(initial);
    void load(initial);
    return () => request.current?.abort();
  }, []);

  function changeScope(value: string) {
    const next = value === "all" ? "all" : "customers";
    const url = new URL(window.location.href);
    if (next === "all") url.searchParams.set("scope", next);
    else url.searchParams.delete("scope");
    window.history.replaceState(window.history.state, "", url);
    setScope(next);
    setData(null);
    void load(next);
  }

  const scopeQuery = scope === "customers" ? "?scope=customers" : "";
  const statusHref = (status: string) =>
    "/admin/tasks?status=" + status + (scope === "customers" ? "&scope=customers" : "");
  const metrics = [
    {label: "客户档案", value: data?.customers, href: "/admin/customers", icon: UsersRound},
    {label: "全部工单", value: data?.total_tasks, href: "/admin/tasks" + scopeQuery, icon: ClipboardList},
    {label: "未结工单 SLA 超时", value: data?.open_sla_overdue, icon: Timer,
      href: "/admin/tasks?sla=OPEN_BREACHED" + (scope === "customers" ? "&scope=customers" : ""),
      alert: Boolean(data?.open_sla_overdue), accessible: `查看 ${data?.open_sla_overdue} 张未结 SLA 超时工单`},
    {label: "审核已完成", value: data?.completed, href: statusHref("COMPLETED"), icon: CheckCircle2},
  ];
  const other = data ? [
    ["PAUSED", "已暂停", data.paused], ["STOPPED", "已终止", data.stopped], ["CANCELLED", "已取消", data.cancelled],
  ] as const : [];

  return <PageFrame kind="analytics" label="客户工单看板">
    <PageHeading title="客户与工单看板" actions={
      <div className={styles.actions}>
        <select className="filter-select" aria-label="看板统计范围" value={scope} onChange={e => changeScope(e.target.value)}>
          <option value="customers">客户工单</option><option value="all">全部工单</option>
        </select>
        <button className="btn" type="button" onClick={() => void load(scope)} disabled={loading}>
          <RefreshCcw size={15} className={loading ? "spin" : ""}/>刷新
        </button>
        <Link className="btn btn-primary" href="/admin/customers"><ContactRound size={16}/>从客户派单</Link>
      </div>
    }/>
    <Feedback error={error && data ? "刷新失败，当前显示上次结果。" + error : error}/>
    <div className={styles.metrics} aria-busy={loading}>
      <SummaryBand items={metrics.map(({label, value, href, icon: Icon, alert, accessible}) => ({
        label, value: value === undefined ? "—" :
          <Link href={href} aria-label={accessible ?? `查看${label}，${value}`} data-alert={alert}>
            {value}<Icon aria-hidden="true" size={20}/>
          </Link>,
      }))}/>
    </div>
    <div className={styles.bar}>
      <h2>工单进度</h2>
      {data && data.total_tasks > 0 && <div className={styles.completion}>
        <progress aria-label="完成占比" max={data.total_tasks} value={data.completed}/>
        已完成 {Math.round(data.completed / data.total_tasks * 100)}%
      </div>}
      <Link className="btn btn-sm" href={"/admin/reports" + scopeQuery}><BarChart3 size={15}/>统计分析</Link>
    </div>
    <div className={styles.board} aria-busy={loading}>
      {columns.map(([status, label]) => {
        const cards = data?.board.filter(t => t.status === status) ?? [];
        const total = Number(cards[0]?.column_total ?? 0);
        return <section key={status} className={styles.column} data-status={status} aria-label={label + "工单"}>
          <h3 className={styles.columnTitle}>
            <Link href={statusHref(status)}>{label}<span>{data ? total : "—"}</span><ArrowUpRight size={16} aria-hidden="true"/></Link>
          </h3>
          {cards.map(ticket => <TicketCard key={ticket.id} ticket={ticket}/>)}
          {!cards.length && <p className={styles.empty}>
            <Inbox size={21} aria-hidden="true"/>{loading ? "正在读取…" : data ? "暂无" + label + "工单" : "暂未取得数据"}
          </p>}
          {total > cards.length && <Link className={styles.more} href={statusHref(status)}>
            查看全部 {total} 张{label}工单 <ChevronRight size={14} aria-hidden="true"/>
          </Link>}
        </section>;
      })}
    </div>
    {other.some(([, , count]) => count > 0) && <div className={styles.other} aria-label="暂停及关闭的工单">
      {other.filter(([, , count]) => count > 0).map(([status, label, count]) =>
        <Link key={status} href={statusHref(status)}>{label} {count}<ChevronRight size={14} aria-hidden="true"/></Link>)}
    </div>}
    <nav aria-label="客户业务入口" className={styles.shortcuts}>
      <Link href="/admin/people"><UsersRound size={16}/>企微组织架构</Link>
      <Link href="/admin/kf"><MessageCircle size={16}/>回复客服来信</Link>
      <Link href="/admin/comments"><MessageSquareText size={16}/>从评论定位客户</Link>
      <Link href="/admin/sla"><Timer size={16}/>配置 SLA 提醒</Link>
    </nav>
  </PageFrame>;
}
