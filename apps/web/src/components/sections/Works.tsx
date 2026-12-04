"use client";
import { useState } from "react";
import { RefreshCcw } from "lucide-react";
import { PageFrame } from "@/components/DesignSystem";
import { DateCell, Empty, Feedback, Field, Modal, PageHeading, Table } from "@/components/Ui";
import { jsonPost, type RecordRow } from "@/lib/api";
import { useAction, useRows } from "@/lib/hooks";
import { ArchiveImport, ArchiveLink, ArchivePager, useArchiveRows } from "./ArchiveTools";

function PublishClaims({ work, close, refresh }: { work: RecordRow; close: () => void; refresh: () => void }) {
  const claims = useRows("works/" + work.id + "/publish-claims");
  const [selected, setSelected] = useState("");
  const [reason, setReason] = useState("");
  const action = useAction();
  const choice = claims.rows.find(r => String(r.id) === selected);
  const evidence = choice ?? claims.rows[0];
  async function review(decision: "APPROVED" | "REJECTED") {
    if (!choice || reason.trim().length < 4 || action.busy) return;
    const result = await action.run(() => jsonPost("works/" + work.id + "/publish-claims/" + choice.id + "/review", { decision, reason }),
      decision === "APPROVED" ? "已确认归属，执行人可重新提交。" : "已驳回归属申请。");
    if (result) { setSelected(""); setReason(""); await claims.reload(); refresh(); }
  }
  return <Modal title="核对作品发布归属" onClose={close}>
    {evidence && <><p>{String(evidence.source_title || "作品 W" + work.id)}　<ArchiveLink row={evidence}/></p>
      <p className="small muted">来源作者　{String(evidence.source_author || "未提供昵称")} · {String(evidence.source_author_uid || "未提供 UID")}</p></>}
    {claims.rows.length > 0 && <>
      <Field label="申请的执行人和发布工单"><select value={selected} onChange={e => { setSelected(e.target.value); setReason(""); }}>
        <option value="">请选择申请</option>{claims.rows.map(r => <option key={String(r.id)} value={String(r.id)}>
          {String(r.employee)} · {String(r.person_no)} · {String(r.task_no)} · {String(r.task_title)}</option>)}</select>
      </Field>
      <Field label="核验依据" tip="核对来源作品和执行人提供的发布证据后，记录确认或驳回的依据。">
        <textarea required minLength={4} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/>
      </Field>
      <div className="form-actions">
        <button type="button" className="btn" disabled={!choice || reason.trim().length < 4 || action.busy} onClick={() => review("REJECTED")}>驳回申请</button>
        <button type="button" className="btn btn-primary" disabled={!choice || reason.trim().length < 4 || action.busy} onClick={() => review("APPROVED")}>确认归属</button>
      </div>
    </>}
    {claims.loading && <p role="status">正在加载申请…</p>}
    {!claims.loading && !claims.error && !claims.rows.length && <p>该作品的归属申请均已处理。</p>}
    <Feedback error={claims.error || action.error} message={action.message}/>
  </Modal>;
}

export default function Works() {
  const [q, setQ] = useState("");
  const [claimWork, setClaimWork] = useState<RecordRow | null>(null);
  const archive = useArchiveRows("works", { q });
  return <><PageHeading eyebrow="数据治理" title="作品管理" description="检索已采集和已回传的作品，查看关联评论。"
    actions={<ArchiveImport reload={archive.reload}/>}/>
    <PageFrame kind="table" label="作品列表">
      <div className="table-toolbar"><input className="filter-input" type="search" aria-label="搜索作品"
        placeholder="标题、作者、来源 ID 或链接" value={q} onChange={e => setQ(e.target.value)}/>
        <button className="btn" onClick={archive.reload} disabled={archive.loading}><RefreshCcw size={14}/>刷新</button>
      </div>
      <Feedback error={archive.error}/>
      {archive.loading ? <p role="status" className="muted">加载作品中…</p> : !archive.error && <>
        {archive.rows.length ? <Table head={["作品", "渠道 / 来源 ID", "作者", "原始链接", "发布或建档时间", "关联评论"]} rows={archive.rows.map(w => [
          <strong key="title">{String(w.source_title || "作品 W" + w.id)}</strong>,
          <div key="source">{String(w.platform)}<br/><small>{String(w.platform_work_id || "执行回传")}</small></div>,
          <div key="author">{String(w.author_name || "—")}{Boolean(w.source_author_uid) && <small> · {String(w.source_author_uid)}</small>}</div>,
          <ArchiveLink key="url" row={w}/>, <DateCell key="date" value={w.published_at || w.created_at}/>,
          <div key="actions" className="row-actions"><a className="link-blue" href={"/admin/comments?workId=" + w.id}>{String(w.comment_count || 0)} 条评论</a>
            {Number(w.pending_publish_claims)>0 && <button type="button" className="btn btn-sm" onClick={() => setClaimWork(w)}>核对发布归属（{String(w.pending_publish_claims)}）</button>}</div>,
        ])}/> : <Empty message={q ? "没有匹配的作品。" : "可导入采集服务导出的作品和评论。"} />}
        <ArchivePager {...archive}/>
      </>}
    </PageFrame>
    {claimWork && <PublishClaims work={claimWork} close={() => setClaimWork(null)} refresh={archive.reload}/>}
  </>;
}
