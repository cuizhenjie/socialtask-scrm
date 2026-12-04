import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { display, formatDate, type RecordRow } from "@/lib/api";
import type { InboxCard } from "@/lib/wecom-inbox-card";

type Props = { card: InboxCard; taskId?: unknown; label?: string };

export function WecomTicketCard({ card, taskId, label }: Props) {
  const id = String(taskId ?? "");
  const hasTask = /^[1-9]\d*$/.test(id);
  return <div className="inbox-card-wrap">
    {label && <small className="inbox-card-label">{label}</small>}
    <article className="wecom-ticket-card" aria-label={card.title}>
      <div className="wecom-ticket-content">
        {card.source && <div className="wecom-card-source">{card.source}</div>}
        <h3>{card.title}</h3>
        {card.description && <p>{card.description}</p>}
        {!!card.rows?.length && <dl>{card.rows.map((row, i) =>
          <div key={i}><dt>{row.label}</dt><dd>{row.value}</dd></div>
        )}</dl>}
        {!!card.buttons?.length && <ul className="wecom-card-buttons" aria-label="企微客户端按钮预览">
          {card.buttons.map((button, i) => <li key={i} data-style={button.style}>{button.text}</li>)}
        </ul>}
      </div>
      {hasTask ? <Link className="wecom-card-link" href={`/admin/tasks?task=${id}`}>
        {card.linkText || "查看关联工单"}<span className="sr-only"> #{id}</span><ChevronRight size={16} aria-hidden="true"/></Link>
        : card.linkText && <span className="wecom-card-link">{card.linkText}</span>}
    </article>
  </div>;
}

export function LinkedTicketCard({ ticket }: { ticket: RecordRow }) {
  const fields = [
    { label: "工单编号", value: String(ticket.task_no || `#${ticket.id}`) },
    { label: "状态", value: display(ticket.status) },
    { label: "执行人", value: String(ticket.assignee_name || "—") },
    { label: "优先级", value: display(ticket.priority) },
    { label: "截止时间", value: formatDate(ticket.due_at) },
  ];
  return <WecomTicketCard label="关联工单 · 当前信息" taskId={ticket.id}
    card={{ title: String(ticket.title || "服务工单"), rows: fields }}/>;
}
