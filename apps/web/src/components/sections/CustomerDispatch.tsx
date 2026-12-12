"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Field, Feedback, Modal, SubmitButton } from "@/components/Ui";
import { TicketFields, type TicketTemplate } from "@/components/TicketFields";
import { api, dateInputFuture, jsonPost, type RecordRow } from "@/lib/api";

type Preview = {
  configured:boolean;
  selection:string;
  members:{id:number; name:string; customerNo:string; assigneeName:string | null; assigneeId:number | null; canSignIn:boolean; issue:string}[];
  source:{id:number; nickname:string; content:string; comment_url:string|null; work_url:string; active_task_id:number | null} | null;
};

export function CustomerDispatch({ ids, commentId, onClose, onCreated }:{
  ids:number[]; commentId:number | null; onClose:()=>void; onCreated:(batch:string,task:number | null)=>void;
}) {
  const [preview,setPreview] = useState<Preview | null>(null);
  const [revision,setRevision] = useState(0);
  const [busy,setBusy] = useState(false);
  const [uploading,setUploading] = useState(false);
  const [error,setError] = useState("");
  const [title,setTitle] = useState(commentId ? "评论回复" : "");
  const [description,setDescription] = useState("");
  const [message,setMessage] = useState("");
  const [deadline,setDeadline] = useState(()=>dateInputFuture(24));
  const [priority,setPriority] = useState("NORMAL");
  const [templates,setTemplates] = useState<TicketTemplate[]>([]);
  const [packages,setPackages] = useState<RecordRow[]>([]);
  const [templateKey,setTemplateKey] = useState("");
  const [templateError,setTemplateError] = useState("");
  const [values,setValues] = useState<Record<string,string|number|boolean>>({});
  const template = templates.find(t=>t.key===templateKey);
  const request = useRef("");
  const submitting = useRef(false);
  const bytes = new TextEncoder().encode(message.trim()).length;

  useEffect(()=>{
    let active = true;
    setError("");setPreview(null);
    jsonPost<Preview>("tickets/customer-dispatch/preview",{customerIds:ids,sourceCommentId:commentId})
      .then(result=>{if(active)setPreview(result);})
      .catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[ids,commentId,revision]);

  async function loadTemplates() {
    try {
      const [options,material] = await Promise.all([api<TicketTemplate[]>("ticket-templates"),api<RecordRow[]>("content-packages")]);
      setTemplates(options);setPackages(material.filter(m=>m.review_status==="APPROVED"));setTemplateError("");
    } catch(e) { setTemplateError((e as Error).message); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!preview || uploading || submitting.current) return;
    submitting.current=true;setBusy(true);setError("");
    try {
      if (!request.current) request.current=crypto.randomUUID();
      const result = await jsonPost<{batch_id:string;task_ids:number[]}>("tickets/customer-dispatch",{
        requestId:request.current,selection:preview.selection,customerIds:ids,sourceCommentId:commentId,title,description,
        customerMessage:message,priority,deadline:new Date(deadline).toISOString(),
        ...(template ? {templateKey:template.key,templateVersion:template.version,fieldValues:values} : {}),
      });
      onCreated(result.batch_id,result.task_ids.length===1 ? result.task_ids[0] : null);
    } catch(e) { setError((e as Error).message); }
    finally { submitting.current=false;setBusy(false); }
  }

  return <Modal title={commentId ? "发送评论回复工单" : "向客户派发工单"} onClose={()=>{if(!submitting.current)onClose();}}>
    <form onSubmit={submit}>
      {!preview && !error && <p role="status">正在核对客户和跟进成员…</p>}
      {preview && <>
        <h3 className="section-label">收件客户 · {preview.members.length} 位</h3>
        <ul className="detail-list" style={{maxHeight:200,overflowY:"auto"}}>{preview.members.map(m=><li key={m.id} className="detail-field">
          <a className="link-blue" href={`/admin/customers/${m.id}`}>{m.name} · {m.customerNo}</a>
          <span>{m.issue || `跟进成员　${m.assigneeName}`}</span>
          {!m.issue&&!m.canSignIn&&<small>该成员需要<a className="link-blue" href={`/admin/people?personId=${m.assigneeId}`} target="_blank" rel="noopener noreferrer">开通执行端登录</a>后回传结果。</small>}</li>)}</ul>
        {!preview.configured && <Feedback error="请在系统设置核对企业微信客户联系凭据。"/>}
        {preview.source && <div className="info-note"><b>原评论 · {preview.source.nickname}</b><p>{preview.source.content}</p>
          <a href={preview.source.comment_url||preview.source.work_url} target="_blank" rel="noopener noreferrer" className="link-blue">{preview.source.comment_url?"打开原评论":"打开来源作品"}</a>
          {preview.source.active_task_id && <p><a className="link-blue" href={`/admin/tasks?task=${preview.source.active_task_id}`}>已有待处理工单，查看进度</a></p>}</div>}
        <Field label="工单标题"><input required maxLength={240} value={title} onChange={e=>setTitle(e.target.value)}/></Field>
        <Field label="给跟进成员的处理说明"><textarea required maxLength={3000} value={description} onChange={e=>setDescription(e.target.value)}/></Field>
        <Field label="发给客户的工单内容" tip={`成员在企微确认后发送以下正文。当前 ${bytes} / 4000 字节。`}>
          <textarea required rows={4} maxLength={4000} value={message} onChange={e=>setMessage(e.target.value)}/>
        </Field>
        {preview.source && <button type="button" className="btn btn-sm" onClick={()=>setMessage(value=>[value.trim(),preview.source?.comment_url||preview.source?.work_url].filter(Boolean).join("\n"))}>{preview.source.comment_url?"将评论链接加入客户消息":"将来源作品链接加入客户消息"}</button>}
        <div className="form-grid"><Field label="业务截止时间"><input required type="datetime-local" value={deadline} onChange={e=>setDeadline(e.target.value)}/></Field>
          <Field label="优先级"><select value={priority} onChange={e=>setPriority(e.target.value)}>
            <option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option>
          </select></Field></div>
        <details onToggle={e=>{if(e.currentTarget.open && !templates.length)void loadTemplates();}}><summary>内部工单模板</summary>
          <Feedback error={templateError}/>
          <Field label="工单模板"><select value={templateKey} onChange={e=>{setTemplateKey(e.target.value);setValues({});}}>
            <option value="">普通服务工单</option>{templates.map(t=><option key={t.key} value={t.key}>{t.title} · v{t.version}</option>)}
          </select></Field>
          {template&&<TicketFields key={template.key+":"+template.version} onUploadingChange={setUploading} fields={template.fields.filter(f=>f.phase==="DISPATCH")} values={values} onChange={setValues} packages={packages}/>}
        </details>
        <p className="muted small">每位客户对应一张工单。跟进成员记录客户反馈并提交，管理员审核后计入完成。</p>
      </>}
      <Feedback error={error}/>
      <div className="form-actions"><button type="button" className="btn" disabled={busy} onClick={()=>setRevision(v=>v+1)}>重新核对客户</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
        <SubmitButton busy={busy} disabled={uploading||!preview?.configured||Boolean(preview.source?.active_task_id)||preview.members.some(m=>m.issue)||bytes>4000}>
          创建 {ids.length} 张工单并提交企微
        </SubmitButton></div>
    </form>
  </Modal>;
}
