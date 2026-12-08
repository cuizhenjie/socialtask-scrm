"use client";
import { useDeferredValue, useState, type FormEvent } from "react";
import { MessageSquareText, Plus, RefreshCcw, UsersRound } from "lucide-react";
import { formatDate, jsonPost, type RecordRow } from "@/lib/api";
import { useAction, useRows } from "@/lib/hooks";
import { PageFrame } from "@/components/DesignSystem";
import { DateCell, Drawer, Empty, Feedback, Field, Modal, PageHeading, SubmitButton, Table } from "@/components/Ui";
import { ArchiveImport, ArchiveLink, ArchivePager, useArchiveRows } from "./ArchiveTools";

const commentInitial=(comment:RecordRow)=>Array.from(String(comment.nickname||"评").trim())[0]??"?";
/* 核对抽屉：左侧保留评论库列表，右侧展开评论原文、来源作品与候选客户的完整上下文，
   选定客户后直接进入评论回复工单。抽屉与弹窗共用焦点陷阱，键盘可达性一致。 */
function ReplyCustomer({ comment, filterCustomer, close }: { comment: RecordRow; filterCustomer: string; close: () => void }) {
  const [q,setQ] = useState("");
  const [customerId,setCustomerId] = useState(filterCustomer);
  const query = useDeferredValue(q.trim());
  const matches = useRows("comments/" + comment.id + "/customers");
  const params = new URLSearchParams({ q: query, pageSize: "30" });
  const search = useRows("customers?" + params.toString());
  const action = useAction();
  const options = new Map<number, RecordRow>();
  for (const row of matches.rows) options.set(Number(row.id), row);
  for (const row of search.rows) if (row.status !== "MERGED" && !options.has(Number(row.id))) options.set(Number(row.id), row);
  const only = !q && matches.rows.length === 1 ? String(matches.rows[0].id) : "";
  const chosen = options.get(Number(customerId || only));
  async function proceed(event: FormEvent) {
    event.preventDefault();
    if (!chosen || chosen.do_not_contact || action.busy) return;
    const confirmed = await action.run(() => jsonPost("comments/" + comment.id + "/customer", { customerId: Number(chosen.id) }), "");
    if (confirmed) window.location.assign("/admin/tasks?customerId=" + chosen.id + "&commentId=" + comment.id);
  }
  const blocked=Boolean(query)&&(q.trim()!==query||search.loading);
  return <Drawer title="核对客户并创建评论回复工单" onClose={close} footer={<>
    <button type="button" className="btn" onClick={close}>取消</button>
    <SubmitButton busy={action.busy} form="comment-reply-form"
      disabled={!chosen || Boolean(chosen.do_not_contact) || blocked}>确认客户并填写工单</SubmitButton>
  </>}>
    <form id="comment-reply-form" onSubmit={proceed}>
      <section className="context-card">
        <h2><MessageSquareText size={17}/> 评论原文</h2>
        <div className="context-member"><span className="inbox-avatar">{commentInitial(comment)}</span>
          <div><b>{String(comment.nickname||"未署名用户")}</b>
            <span className="context-binding">{String(comment.platform||"评论")}{comment.external_uid?" · UID "+String(comment.external_uid):""}</span></div>
        </div>
        <p className="wrap-cell">{String(comment.content)}</p>
        <dl className="context-details">
          <div><dt>评论编号</dt><dd>#{String(comment.id)}</dd></div>
          <div><dt>来源作品</dt><dd>{String(comment.work_title||"作品 W"+String(comment.work_id||""))}</dd></div>
          <div><dt>评论分类</dt><dd>{String(comment.category||"—")}</dd></div>
          <div><dt>发布或登记时间</dt><dd>{formatDate(comment.published_at||comment.created_at)}</dd></div>
        </dl>
        <ArchiveLink row={comment}/>
      </section>
      <section className="context-card">
        <h2><UsersRound size={17}/> 核对客户</h2>
        <Field label="搜索客户" tip="可用企微客户编号、昵称或公域 ID 查找。请核对所选客户。">
          <input type="search" value={q} placeholder="输入编号、昵称或 ID" onChange={e => { setQ(e.target.value); setCustomerId(""); }}/>
        </Field>
        <Field label="回复工单的目标客户">
          <select required value={chosen ? String(chosen.id) : ""} onChange={e => setCustomerId(e.target.value)}>
            <option value="">请选择客户</option>
            {Array.from(options.values()).map(row => <option key={String(row.id)} value={String(row.id)}>
              {String(row.nickname)} · {String(row.customer_no)}{row.linked ? " · 已关联客户" : ""}
              {row.comment_author ? " · 评论作者 UID" : ""}{row.work_author ? " · 作品作者 UID" : ""}
            </option>)}
          </select>
        </Field>
        {!matches.loading && !matches.error && !matches.rows.length && !q && <p className="small muted">暂无已关联或 UID 匹配的客户，请搜索客户。</p>}
        {chosen && <div className="context-source">
          <span>{String(chosen.nickname)} · {String(chosen.customer_no)}</span>
          <small>{chosen.company ? String(chosen.company) : String(chosen.segment_name||"未分组")}{chosen.external_userid ? " · WeCom "+String(chosen.external_userid) : ""}</small>
          <p>{chosen.comment_author ? "命中评论作者 UID" : chosen.work_author ? "命中作品作者 UID" : chosen.linked ? "该评论已关联此客户" : "按名称或编号检索到的客户"}
            {chosen.do_not_contact ? "；该客户已停止联系" : ""}</p>
        </div>}
        {chosen && <a className="link-blue" href={"/admin/customers/" + chosen.id} target="_blank" rel="noreferrer">查看所选客户档案</a>}
        <Feedback error={matches.error || search.error || action.error || (chosen?.do_not_contact ? "该客户已停止联系" : "")}/>
      </section>
    </form>
  </Drawer>;
}

function ManualComment({ initialWork, close, done }: { initialWork: string; close: () => void; done: () => void }) {
  const [workId,setWorkId] = useState(initialWork);
  const [q,setQ] = useState("");
  const [nickname,setNickname] = useState(""), [uid,setUid] = useState(""), [content,setContent] = useState(""), [category,setCategory] = useState("其他");
  const workQuery = useDeferredValue(q);
  const params = new URLSearchParams();
  if (initialWork) params.set("workId", initialWork);
  else { params.set("q", workQuery); params.set("limit", "30"); }
  const works = useRows("works?" + params.toString());
  const action = useAction();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const saved = await action.run(() => jsonPost("works/" + workId + "/comments", { nickname, externalUid: uid || null, content, category }), "");
    if (saved) done();
  }
  return <Modal title="登记评论" onClose={close}><form onSubmit={submit}>
    {!initialWork && <Field label="查找来源作品"><input type="search" placeholder="标题或来源 ID" value={q} onChange={e => { setQ(e.target.value); setWorkId(""); }}/></Field>}
    <Field label="来源作品"><select required value={workId} onChange={e => setWorkId(e.target.value)}>
      <option value="">请选择作品</option>{works.rows.map(w => <option key={String(w.id)} value={String(w.id)}>W{String(w.id)} · {String(w.source_title || w.author_name || w.work_url)}</option>)}</select>
    </Field>
    <Field label="评论用户昵称"><input required maxLength={160} value={nickname} onChange={e => setNickname(e.target.value)}/></Field>
    <Field label="评论用户 UID"><input maxLength={160} value={uid} onChange={e => setUid(e.target.value)}/></Field>
    <Field label="评论原文"><textarea required maxLength={10000} value={content} onChange={e => setContent(e.target.value)}/></Field>
    <Field label="评论分类"><input maxLength={40} value={category} onChange={e => setCategory(e.target.value)}/></Field>
    <Feedback error={works.error || action.error}/>
    <div className="form-actions"><button type="button" className="btn" onClick={close}>取消</button><SubmitButton busy={action.busy}>保存评论</SubmitButton></div>
  </form></Modal>;
}

export default function Comments({ workId = "", customerId = "", commentId = "" }: { workId?: string; customerId?: string; commentId?: string }) {
  const [q,setQ] = useState(""), [category,setCategory] = useState("");
  const [selected,setSelected] = useState<RecordRow | null>(null), [manual,setManual] = useState(false);
  const archive = useArchiveRows("comments", { q, category, workId, customerId, commentId });
  return <><PageHeading eyebrow="数据治理" title="评论与互动记录" description="检索原文、定位客户并下发评论回复工单。"
    actions={<><ArchiveImport reload={archive.reload}/><button className="btn" onClick={() => setManual(true)}><Plus size={14}/>登记评论</button></>}/>
    <PageFrame kind="table" label="评论档案">
      {(workId || customerId || commentId) && <p className="small">当前范围　{workId && "作品 W" + workId + "　"}
        {customerId && <a href={"/admin/customers/" + customerId} className="link-blue">客户档案 #{customerId}　</a>}
        {commentId && "评论 #" + commentId + "　"}<a href="/admin/comments" className="link-blue">查看全部评论</a></p>}
      <div className="table-toolbar"><div className="filters">
        <input type="search" className="filter-input" aria-label="搜索评论" placeholder="原文、昵称、作品或评论 ID" value={q} onChange={e => setQ(e.target.value)}/>
        {/* 分类筛选是精确匹配，和上方「包含」检索互补（检索框已覆盖分类的模糊查找），所以占位符写明要输入完整分类名。 */}
        <input type="search" className="filter-input" aria-label="按分类筛选评论" placeholder="按完整分类名筛选" value={category} onChange={e => setCategory(e.target.value)}/>
      </div><button className="btn" onClick={archive.reload} disabled={archive.loading}><RefreshCcw size={14}/>刷新</button></div>
      <Feedback error={archive.error}/>
      {archive.loading ? <p role="status" className="muted">加载评论中…</p> : !archive.error && <>
        {archive.rows.length ? <Table head={["评论用户", "原文", "来源作品", "分类", "发布或登记时间", "操作"]} rows={archive.rows.map(c => [
          <div key="author"><strong>{String(c.nickname)}</strong><br/><small>{String(c.platform)}{c.external_uid ? " · " + c.external_uid : ""}</small></div>,
          <div key="body" className="wrap-cell">{String(c.content)}</div>,
          <div key="work">{String(c.work_title || "作品 W" + c.work_id)}<br/><ArchiveLink row={c}/></div>,
          String(c.category), <DateCell key="date" value={c.published_at || c.created_at}/>,
          <button key="reply" className="btn btn-sm" onClick={() => setSelected(c)}>定位客户 / 回复工单</button>,
        ])}/> : <Empty message={q || category || workId || customerId || commentId ? "当前检索范围内没有评论。" : "可导入采集文件或登记评论。"} />}
        <ArchivePager {...archive}/>
      </>}
    </PageFrame>
    {selected && <ReplyCustomer comment={selected} filterCustomer={customerId} close={() => setSelected(null)}/>}
    {manual && <ManualComment initialWork={workId} close={() => setManual(false)} done={() => { setManual(false); void archive.reload(); }}/>}
  </>;
}
