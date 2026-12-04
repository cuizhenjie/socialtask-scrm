import Link from "next/link";
import type { RecordRow } from "@/lib/api";
import type { InboxCard } from "@/lib/wecom-inbox-card";
import { WecomTicketCard } from "./WecomTicketCard";

export function NoticeCardPreview({notice}: {notice: RecordRow}) {
  const card = notice.card as InboxCard | null;
  if (card) return <details className="notice-card-preview">
    <summary className="link-blue">{notice.task_id ? `#${notice.task_id} · 查看卡片` : "查看通知卡片"}</summary>
    <WecomTicketCard card={card} taskId={notice.task_id}/>
  </details>;
  return notice.task_id ? <Link className="link-blue" href={`/admin/tasks?task=${notice.task_id}`}>#{String(notice.task_id)}</Link> : "—";
}
