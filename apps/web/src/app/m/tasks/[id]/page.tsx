"use client";
import styles from "../../MobileWorkspace.module.css";
import {filterQuery,readTaskFilter} from "../../task-filter";
import {customerDeliveryLabel} from "@/lib/customer-delivery-labels";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {useRouter,useParams} from "next/navigation";
import Link from "next/link";
import {ArrowLeft,ArrowRight,ExternalLink,UploadCloud,Info,ShieldCheck,Clock3,ShieldAlert} from "lucide-react";
import {PageFrame} from "@/components/DesignSystem";
import {AuthGate} from "@/components/AuthGate";
import {api,display,typeMap,formatDate,type RecordRow} from "@/lib/api";
import {uploadAttachment} from "@/lib/upload-attachment";
import {DispatchSnapshot,TicketFields,TicketResultNotes,resultNotesLabel,type TicketSnapshot} from "@/components/TicketFields";
import {Status,Field,Feedback,SubmitButton} from "@/components/Ui";
type FormValues={link?:string;confirmed?:boolean;reply?:string;note?:string;fieldValues?:Record<string,string|number|boolean>;publishSource?:string;identityConfirmed?:boolean;intent?:string;focusPoints?:string;continueContact?:string};
type Draft=FormValues&{savedAt?:number};
function hasDraft(d:FormValues){return Boolean(d.link||d.confirmed||d.note||(d.reply&&d.reply!=="NO_REPLY")||Object.keys(d.fieldValues||{}).length>0||d.identityConfirmed||d.focusPoints||(d.intent&&d.intent!=="UNKNOWN")||(d.continueContact&&d.continueContact!=="UNKNOWN"));}
function normalized(d:FormValues):Required<FormValues>{return {link:d.link||"",confirmed:Boolean(d.confirmed),reply:d.reply||"NO_REPLY",note:d.note||"",fieldValues:d.fieldValues||{},publishSource:d.publishSource||"PLATFORM",identityConfirmed:Boolean(d.identityConfirmed),intent:d.intent||"UNKNOWN",focusPoints:d.focusPoints||"",continueContact:d.continueContact||"UNKNOWN"};}
// 草稿只在本机保留 7 天，到期视为没有草稿。
const DRAFT_TTL=7*24*60*60*1000;
export default function MobileTaskDetail(){
 const {id}=useParams<{id:string}>();
 return <AuthGate>{user=>{
  const owner=user.id?String(user.id):"";
  return <TaskForm key={`${owner}:${id}`} id={id} owner={owner}/>;
 }}</AuthGate>;
}
function TaskForm({id,owner}:{id:string;owner:string}){
 const router=useRouter();const[task,setTask]=useState<RecordRow|null>(null);const[error,setError]=useState("");const[busy,setBusy]=useState(false);const[link,setLink]=useState("");const[confirmed,setConfirmed]=useState(false);const[file,setFile]=useState<File|null>(null);const[reply,setReply]=useState("NO_REPLY");const[note,setNote]=useState("");
 const[publishSource,setPublishSource]=useState("PLATFORM");const[identityConfirmed,setIdentityConfirmed]=useState(false);const[intent,setIntent]=useState("UNKNOWN");const[focusPoints,setFocusPoints]=useState("");const[continueContact,setContinueContact]=useState("UNKNOWN");
 const [fieldValues,setFieldValues]=useState<Record<string,string|number|boolean>>({});
 const [draftReady,setDraftReady]=useState(false);const [draftRestored,setDraftRestored]=useState(false);const[prefilled,setPrefilled]=useState(false);const[preview,setPreview]=useState("");
 const [returnPath,setReturnPath]=useState("/m");
 const [draftStatus,setDraftStatus]=useState<"saved"|"failed"|"empty">("empty");
 const [uploading,setUploading]=useState(false);
 const submitting=useRef(false);
 const fileInput=useRef<HTMLInputElement>(null);
 useEffect(()=>{setReturnPath("/m"+filterQuery(readTaskFilter(window.location.search)));},[id]);
 const prefilledJson=useRef<string|null>(null);
 const storedJson=useRef<string|null>(null);
 // 草稿按登录人存入本地存储：企微每次点开链接都是新的标签页，会话存储里的草稿带不过去。
 const draftKey=owner?`socialtask:draft:${owner}:${id}`:null;
 function applyDraft(d:FormValues){const n=normalized(d);setLink(n.link);setConfirmed(n.confirmed);setReply(n.reply);setNote(n.note);setFieldValues(n.fieldValues);setPublishSource(n.publishSource);setIdentityConfirmed(n.identityConfirmed);setIntent(n.intent);setFocusPoints(n.focusPoints);setContinueContact(n.continueContact);}
 function applyLastSubmission(t:RecordRow){
  const first=Array.isArray(t.submissions)?t.submissions[0] as RecordRow|undefined:undefined;
  const raw=first?.payload_json;if(raw===undefined||raw===null)return;
  const p=(typeof raw==="string"?JSON.parse(String(raw)):raw) as RecordRow;
  const d:FormValues={};
  if(typeof p.notes==="string")d.note=p.notes;else if(typeof p.note==="string")d.note=p.note;
  if(p.fieldValues&&typeof p.fieldValues==="object"){
   const raw=payloadOf(t).template_snapshot as TicketSnapshot|undefined;
   const keys=new Set(raw?.template.fields.filter(f=>f.phase==="RESPONSE").map(f=>f.key));
   d.fieldValues=Object.fromEntries(Object.entries(p.fieldValues as Record<string,unknown>).filter(([k])=>!keys||keys.has(k))) as Record<string,string|number|boolean>;
  }
  if(typeof p.work_url==="string")d.link=p.work_url;
  if(typeof p.publish_time_source==="string")d.publishSource=p.publish_time_source;
  if(typeof p.confirmed==="boolean")d.confirmed=p.confirmed;
  if(typeof p.reply_status==="string")d.reply=p.reply_status;
  if(p.identity_confirmed===true)d.identityConfirmed=true;
  if(typeof p.intent==="string")d.intent=p.intent;
  if(typeof p.focus_points==="string")d.focusPoints=p.focus_points;
  if(typeof p.continue_contact==="string")d.continueContact=p.continue_contact;
  applyDraft(d);
  // 带入的内容不算用户新写的草稿：修改之前不写入本地存储，修改后才按草稿保存。
  prefilledJson.current=JSON.stringify(normalized(d));
  setPrefilled(true);
 }
 useEffect(()=>{
  let alive=true;
  api<RecordRow>(`tasks/${id}`,{headers:{"x-socialtask-viewer-id":owner}}).then(t=>{
   if(!alive)return;
   setTask(t);
   if(t.status!=="PENDING"&&t.status!=="REWORK")return;
   // 仅在本次会话和任务都通过验证后读取该用户的草稿，任务切换时表单整体重建。
   let restored=false;
   if(draftKey)try{
    const raw=localStorage.getItem(draftKey);
    if(raw){
     const d=JSON.parse(raw) as Draft;
     const age=typeof d.savedAt==="number"?Date.now()-d.savedAt:NaN;
     const fresh=d.savedAt===undefined||(age>=0&&age<DRAFT_TTL);
     if(fresh&&hasDraft(normalized(d))){
      // 有时间戳的草稿仅在内容变化时续期。旧格式缺少时间戳，首次恢复后补写一次。
      if(d.savedAt!==undefined)storedJson.current=JSON.stringify(normalized(d));
      applyDraft(d);
      restored=true;
     }
     else localStorage.removeItem(draftKey);
    }
   }catch{/* 浏览器禁用存储时仍可正常填写和提交。 */}
   if(!restored&&t.status==="REWORK")applyLastSubmission(t);
   setDraftRestored(restored);
   setDraftReady(true);
  }).catch(e=>{if(alive)setError(e.message)});
  return()=>{alive=false;};
 },[id,draftKey,owner]);
 useEffect(()=>{
  if(!draftReady||draftKey===null||submitting.current)return;
  const d=normalized({link,confirmed,reply,note,fieldValues,publishSource,identityConfirmed,intent,focusPoints,continueContact});
  const content=JSON.stringify(d);
  if(content===storedJson.current)return;
  const persist=hasDraft(d)&&content!==prefilledJson.current;
  try{
   if(persist)localStorage.setItem(draftKey,JSON.stringify({...d,savedAt:Date.now()}));
   else localStorage.removeItem(draftKey);
   storedJson.current=persist?content:null;
   setDraftStatus(persist?"saved":"empty");
  }catch{setDraftStatus(persist?"failed":"empty");}
 },[draftReady,draftKey,link,confirmed,reply,note,fieldValues,publishSource,identityConfirmed,intent,focusPoints,continueContact]);
 useEffect(()=>{if(!file){setPreview("");return;}const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);},[file]);
  function clearDraft(){if(uploading||submitting.current)return;applyDraft({});setFile(null);if(fileInput.current)fileInput.current.value="";setError("");setDraftRestored(false);setPrefilled(false);prefilledJson.current=null;try{if(draftKey)localStorage.removeItem(draftKey);}catch{}}
 const payload=payloadOf(task);
 const customerDelivery=task?.customer_delivery as RecordRow|undefined;
 const sourceComment=payload.comment_source as RecordRow|undefined;
 const snapshot=payload.template_snapshot as TicketSnapshot|undefined;
 const content=task?.content as RecordRow|undefined;
 let assets:number[]=[];try{const ids=content?.asset_ids_json;if(ids){assets=Array.isArray(ids)?ids.map(Number):JSON.parse(String(ids));}}catch{}
 const slaPaused=Boolean((task?.sla as RecordRow|undefined)?.paused_at);
 const canSubmit=task&&!slaPaused&&["PENDING","REWORK"].includes(String(task.status));
 const isContact=["CONTACT_AUTHOR","CONTACT_ASSISTANT","FOLLOWUP"].includes(String(task?.type));
 const review=task?.last_review as RecordRow|undefined;
 const rejectReason=task?.status==="REWORK"&&review?.action==="REJECT"?String(review.reason||""):"";
 const notesLabel=resultNotesLabel(snapshot?.template.fields);
 // 只要表单里有内容就提供「清空草稿」：当场填写的内容同样可以一键放弃，不必刷新后才出现。
 const hasContent=hasDraft(normalized({link,confirmed,reply,note,fieldValues,publishSource,identityConfirmed,intent,focusPoints,continueContact}))||(preview!=="");
 async function submit(e:FormEvent){
  e.preventDefault();
  if(!task||!canSubmit||uploading||submitting.current)return;
  submitting.current=true;
  setBusy(true);setError("");
  try{
  let attachmentId:number|null=null;
  if(isContact){
   if(!file)throw new Error("联系任务须上传实际私信截图");
   const saved=await uploadAttachment(file,"PRIVATE_MESSAGE",owner);attachmentId=saved.id;
  }
  const contentPayload=task.type==="PUBLISH"?{work_url:link.trim(),publish_time_source:publishSource}:task.type==="OFFICIAL_COMMENT"?{confirmed}:task.type==="SERVICE_TICKET"?{notes:note,...(snapshot?{fieldValues}:{})}: {reply_status:reply,note,identity_confirmed:identityConfirmed,intent,focus_points:focusPoints,continue_contact:continueContact};
  await api(`tasks/${id}/submissions`,{
   method:"POST",headers:{"x-socialtask-viewer-id":owner},
   body:JSON.stringify({payload:contentPayload,attachmentId,expectedVersion:task.version}),
  });
  prefilledJson.current=null;
  try{if(draftKey)localStorage.removeItem(draftKey);}catch{}
  router.replace(returnPath);router.refresh();
  }catch(e){
   submitting.current=false;
   setError((e as Error).message);
   setBusy(false);
  }
 }
 return <div className={`mobile-shell ${styles.detail}`}><div className="mobile-topbar"><Link href={returnPath} aria-label="返回任务列表"><ArrowLeft size={20}/></Link><span>任务详情</span><span className="code">#{id}</span></div>
 <main className="mobile-body mobile-detail-body"><PageFrame kind="form" label="任务详情与提交">
 {!task&&error&&<Feedback error={error}/>}{!task?(error?<div className="mobile-detail"><Link className="btn" href={returnPath}>返回任务列表</Link></div>:<p className="muted" role="status">加载任务中…</p>):<>
 <div className="mobile-detail"><div className="between"><span className="code">{String(task.task_no)}</span><Status value={task.status}/></div>
 <h1 className="mobile-detail-title">{String(task.title)}</h1><div className="meta">{display(task.type,typeMap)} · {String(task.assignee_name)}</div>
 <div className="mobile-deadline">
  <span><Clock3 size={15}/> 截止：{formatDate(task.due_at)}</span>
  {canSubmit&&<a className={styles.jump} href="#task-response">去填写 <ArrowRight size={15}/></a>}
 </div>
 {content&&<div className="detail-content"><h3>作品发布素材</h3><strong>{String(content.title)}</strong><p>{String(content.body)}</p><small>{String(content.hashtags)}</small>
 {assets.length>0&&<div className="mobile-assets">{assets.map(asset=><a key={asset} className="btn btn-sm" href={`/api/proxy/attachments/${asset}`} target="_blank" rel="noopener noreferrer">素材 #{asset} <ExternalLink size={13}/></a>)}</div>}</div>}
 {snapshot&&<DispatchSnapshot snapshot={snapshot}/>}
 {task.work!=null&&<div className="detail-content"><h3>关联作品</h3><a href={String((task.work as RecordRow).work_url)} className="link-blue" target="_blank" rel="noopener noreferrer">打开来源作品 <ExternalLink size={13}/></a></div>}
 {task.customer!=null&&<div className="detail-content"><h3>客户信息</h3><p>{String((task.customer as RecordRow).nickname)} · 当前状态 {display((task.customer as RecordRow).status)}</p></div>}
 {typeof payload.private_message==="string"&&<div className="detail-content"><h3>私信内容</h3><p className="message-script">{String(payload.private_message)}</p><small>须以实际身份沟通；客户回复或拒绝后应立即停止重复联系。</small></div>}
 {customerDelivery&&<div className="detail-content"><h3>发给客户的工单内容</h3><p>{String(customerDelivery.customer_message)}</p><small>{customerDeliveryLabel(customerDelivery.delivery_state,customerDelivery.stop_state)}</small></div>}
 {sourceComment&&<div className="detail-content"><h3>来源评论 · {String(sourceComment.nickname)}</h3><p>{String(sourceComment.content)}</p>{Boolean(sourceComment.comment_url)&&<a href={String(sourceComment.comment_url)} className="link-blue" target="_blank" rel="noopener noreferrer">打开原评论</a>}</div>}
 {typeof payload.comment_text==="string"&&<div className="detail-content"><h3>官方评论文案</h3><p>{String(payload.comment_text)}</p><small>官方助理公开评论只需确认发布，后台管理员将核验评论区。</small></div>}
 </div>
 {canSubmit?<form id="task-response" className="mobile-detail mobile-submit" onSubmit={submit}>
 <fieldset disabled={busy} className={styles.fields}>
 <div className="between"><h2>{task.status==="REWORK"?"返工后重新提交":"提交任务结果"}</h2>{draftReady&&hasContent&&<button type="button" className="btn-link" disabled={uploading} onClick={clearDraft}>清空草稿</button>}</div>
 {task.status==="REWORK"&&<div className="mobile-rework-note" role="status"><ShieldAlert size={16}/><span><b>任务被退回，需返工。</b>{rejectReason?<>退回原因：{rejectReason}{review?.actor_name?<>（{String(review.actor_name)} · {formatDate(review.created_at)}）</>:null}</>:"未记录退回原因，请联系审核人。"}</span></div>}
 {prefilled&&<div className="info-note"><Info size={15}/> 已带入上次提交的内容，{isContact?"截图需重新选择上传":"请按退回原因修改后重新提交"}。</div>}
 {draftRestored&&<div className="info-note"><Info size={15}/> 已自动恢复未提交草稿（图片需重新选择后上传）。</div>}
 {task.type==="PUBLISH"&&<Field label="抖音作品 HTTPS 链接"><input type="url" required value={link} onChange={e=>setLink(e.target.value)} placeholder="https://www.douyin.com/video/..."/><small>作品链接由管理员人工审核，重复链接不可建档。</small></Field>}
 {task.type==="PUBLISH"&&<Field label="发布时间来源"><select value={publishSource} onChange={e=>setPublishSource(e.target.value)}><option value="PLATFORM">平台显示发布时间</option><option value="MANUAL">人工记录发布时间</option><option value="UNKNOWN">无法确认</option></select></Field>}
 {task.type==="OFFICIAL_COMMENT"&&<label className="check-line"><input type="checkbox" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> 我已用真实官方助理身份在作品评论区发布上述内容</label>}
 {task.type==="SERVICE_TICKET"&&<><Field label="服务工单说明">{typeof payload.description==="string"&&<p className="muted">{String(payload.description)}</p>}</Field><TicketResultNotes value={note} onChange={setNote} label={notesLabel}/>{snapshot&&<TicketFields viewerId={owner} fields={snapshot.template.fields.filter(f=>f.phase==="RESPONSE")} values={fieldValues} onChange={setFieldValues} onUploadingChange={setUploading}/>}</>}
 {isContact&&<><Field label="私信截图（必填）"><label className="upload-box"><UploadCloud size={26}/><span>{file?file.name:"选择真实私信截图（JPG/PNG）"}</span><input ref={fileInput} required type="file" disabled={busy} accept="image/jpeg,image/png" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>{preview&&<img className="mobile-shot-preview" src={preview} alt="私信截图预览"/>}<small>仅用于任务核验，上传后仅后台授权管理员可读，到期按系统隐私策略自动清理。</small></Field>
 <Field label="客户回复状态"><select value={reply} onChange={e=>setReply(e.target.value)}><option value="NO_REPLY">未回复</option><option value="REPLIED">已回复</option><option value="UNKNOWN">暂无法判断</option><option value="REFUSED">明确拒绝联系</option></select></Field>
 <label className="check-line"><input type="checkbox" checked={identityConfirmed} onChange={e=>setIdentityConfirmed(e.target.checked)}/> 已确认沟通对象为客户本人或客户授权账号</label>
 <Field label="客户意向"><select value={intent} onChange={e=>setIntent(e.target.value)}><option value="UNKNOWN">暂无法判断</option><option value="HIGH">高意向</option><option value="MEDIUM">中等意向</option><option value="LOW">低意向</option></select></Field>
 <Field label="客户关注点"><textarea value={focusPoints} onChange={e=>setFocusPoints(e.target.value)} placeholder="记录客户关心的问题、顾虑或需求（选填）"/></Field>
 <Field label="是否继续联系"><select value={continueContact} onChange={e=>setContinueContact(e.target.value)}><option value="UNKNOWN">待确认</option><option value="YES">可以继续</option><option value="NO">不再继续</option></select></Field>
 <Field label="补充说明"><textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="记录实际沟通情况和需要跟进的问题"/></Field></>}
 </fieldset>
 {owner===""?<p className={styles.draft} role="status">无法确认当前账号，草稿只在本页保留。请提交后再离开。</p>:draftStatus!=="empty"&&<p className={styles.draft} role="status">
  {draftStatus==="saved"?"草稿已保存到本机，保留 7 天"+(isContact?"，不含私信截图。":"。"):"本机无法保存草稿，请勿在提交前关闭页面。"}
 </p>}
 {uploading&&<p className={styles.draft} role="status">附件上传中，完成后即可提交。</p>}
 <Feedback error={error}/><SubmitButton busy={busy} disabled={uploading}>{task.status==="REWORK"?"重新提交，等待管理员核验":"提交结果，等待管理员核验"} <ArrowRight size={16}/></SubmitButton>
 </form>:<div className="mobile-detail"><div className="mobile-security-note"><ShieldCheck size={18}/> {slaPaused?"SLA 时钟已暂停，请等待管理员恢复后再提交。":"该任务当前状态为“"+display(task.status)+"”，不能再次提交。审核结果以系统记录为准。"}</div><Link className="btn" href={returnPath}>返回任务列表</Link></div>}
 </>}
 </PageFrame></main></div>;
}
function payloadOf(task:RecordRow|null){return task?.payload_json?(typeof task.payload_json==="string"?JSON.parse(String(task.payload_json)):task.payload_json) as RecordRow:{};}
