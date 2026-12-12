"use client";
import {useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {RefreshCcw,Search,Check,RotateCcw,ArrowRightLeft,Ban,ExternalLink,Plus,Send,SlidersHorizontal,ListTodo,Trash2} from "lucide-react";
import {api,ApiError,jsonPost,formatDate,display,typeMap,dateInputFuture,type RecordRow} from "@/lib/api";
import {TicketFields,DispatchSnapshot,resultNotesLabel,type TicketTemplate,type TicketSnapshot} from "@/components/TicketFields";
import {DirectoryPages} from "@/components/WecomDirectoryControls";
import {CustomerDispatch} from "./CustomerDispatch";
import {customerDeliveryLabel,customerStopLabels} from "@/lib/customer-delivery-labels";
import styles from "@/components/Directory.module.css";
import {PageFrame} from "@/components/DesignSystem";
import {useRows,useAction} from "@/lib/hooks";
import {PageHeading,Modal,Field,Feedback,Status,Table,DateCell,SubmitButton,Empty} from "@/components/Ui";
function SubmissionBody({raw,labels}:{raw:unknown;labels:Record<string,string>}){
 let data:RecordRow|null=null;
 try{data=typeof raw==="string"?JSON.parse(raw) as RecordRow:raw as RecordRow;}catch{data=null;}
 if(!data||typeof data!=="object")return <p className="muted small">无回传内容</p>;
 const base=(data.values&&typeof data.values==="object"?data.values:data) as RecordRow;
 const merged:RecordRow={};
 for(const [key,value] of Object.entries(base)){
  if(key==="template_snapshot")continue;
  if(key==="fieldValues"&&value&&typeof value==="object")Object.assign(merged,value as RecordRow);
  else merged[key]=value;
 }
 const entries=Object.entries(merged).filter(([,value])=>value!==null&&value!==undefined&&value!=="");
 if(entries.length===0)return <p className="muted small">无回传内容</p>;
 return <div className="detail-list" style={{marginTop:10}}>{entries.map(([key,value])=>{
  let child:ReactNode;
  if(typeof value==="number")child=<a className="link-blue" href={`/api/proxy/attachments/${value}`} target="_blank" rel="noreferrer">查看附件 #{value}</a>;
  else if(typeof value==="string"&&/^https:\/\//i.test(value))child=<a className="link-blue" href={value} target="_blank" rel="noreferrer">打开外部链接</a>;
  else child=<strong>{String(value)}</strong>;
  return <div className="detail-field" key={key}><label>{labels[key]||key}</label>{child}</div>;
 })}</div>;
}
const QUEUES=[
 {value:"",label:"全部工单"},{value:"PENDING",label:"待处理"},{value:"SUBMITTED",label:"待审核"},
 {value:"REWORK",label:"需返工"},{value:"COMPLETED",label:"已完成"}
];
function clearTaskLink(id:number){
 const url=new URL(window.location.href);
 if(Number(url.searchParams.get("task"))!==id)return;
 url.searchParams.delete("task");
 window.history.replaceState(window.history.state,"",url);
}
function blankTicket(){
 return {title:"",description:"",assigneeId:"",deadline:dateInputFuture(24),priority:"NORMAL"};
}
export default function Tasks(){
 const[q,setQ]=useState(""),[state,setState]=useState(""),[type,setType]=useState(""),[group,setGroup]=useState(""),[tag,setTag]=useState(""),[priority,setPriority]=useState(""),[slaState,setSlaState]=useState("");
 const [dispatch,setDispatch]=useState<{ids:number[];commentId:number|null}|null>(null);
 const [dispatchBatch,setDispatchBatch]=useState("");
 const [page,setPage]=useState(1);
 const pageSize=50;
 const [customerScope,setCustomerScope]=useState(false);
 const [filtersReady,setFiltersReady]=useState(false);
 const query=new URLSearchParams({page:String(page),pageSize:String(pageSize)});if(customerScope)query.set("scope","customers");if(dispatchBatch)query.set("dispatchBatch",dispatchBatch);if(q)query.set("q",q);if(state)query.set("status",state);if(type)query.set("type",type);if(group)query.set("group",group);if(tag)query.set("tagId",tag);if(priority)query.set("priority",priority);if(slaState)query.set("sla",slaState);
 const {rows,loading,error,reload}=useRows(filtersReady?"tasks?"+query.toString():null,q);const[people,setPeople]=useState<RecordRow[]>([]),[groups,setGroups]=useState<RecordRow[]>([]),[tags,setTags]=useState<RecordRow[]>([]);const action=useAction();
 const[detail,setDetail]=useState<RecordRow|null>(null),[reason,setReason]=useState(""),[transferTo,setTransferTo]=useState(""),[newTicket,setNewTicket]=useState(false),[chosenPriority,setChosenPriority]=useState("NORMAL");
 const detailRequest=useRef(0);
 const [ticket,setTicket]=useState(blankTicket);
 const [templateKey,setTemplateKey]=useState("");
 const [options,setOptions]=useState<{templates:TicketTemplate[];packages:RecordRow[]}|null>(null);
 const [templateError,setTemplateError]=useState("");
 const [plainTicket,setPlainTicket]=useState(false);
 const [attempt,setAttempt]=useState(0);
 const [fieldValues,setFieldValues]=useState<Record<string,string|number|boolean>>({});
 const [batchOpen,setBatchOpen]=useState(false);
 const [batchForm,setBatchForm]=useState({title:"",description:"",deadline:dateInputFuture(24),priority:"NORMAL",groupName:"",tagId:""});
 const [batchSelected,setBatchSelected]=useState<number[]>([]);
 const template=options?.templates.find(t=>t.key===templateKey);
 const [uploading,setUploading]=useState(false);
 const readyToSend=!uploading&&(plainTicket?!templateKey:Boolean(options&&(!templateKey||template)));
 useEffect(()=>{
  if(!newTicket&&!batchOpen)return;
  const request=new AbortController();
  const {signal}=request;
  Promise.all([api<TicketTemplate[]>("ticket-templates",{signal}),api<RecordRow[]>("content-packages",{signal})])
   .then(([templates,packages])=>{
    if(!signal.aborted)setOptions({templates,packages:packages.filter(x=>x.review_status==="APPROVED")});
   })
   .catch((error:Error)=>{if(!signal.aborted)setTemplateError(error.message||"请求失败");});
  return ()=>request.abort();
 },[newTicket,batchOpen,attempt]);
 function resetDraft(){
  action.reset();setUploading(false);setOptions(null);setTemplateKey("");setFieldValues({});setTemplateError("");setPlainTicket(false);
 }
 function continueWithoutTemplate(){
  if(!templateError||action.busy)return;
  setTemplateKey("");setFieldValues({});setPlainTicket(true);
 }
 function retryOptions(){
  setPlainTicket(false);setTemplateError("");setAttempt(n=>n+1);
 }
 function openCreate(){
  resetDraft();setTicket(blankTicket());setBatchOpen(false);setNewTicket(true);
 }
 function openBatch(){
  resetDraft();setNewTicket(false);
  setBatchForm({title:"",description:"",deadline:dateInputFuture(24),priority:"NORMAL",groupName:"",tagId:""});
  setBatchSelected([]);setBatchOpen(true);
 }
 function closeDraft(){
  if(action.busy)return;
  setNewTicket(false);setBatchOpen(false);action.reset();
 }
 const templatePicker=<>
  <Field label="工单模板"><select value={templateKey} disabled={!options||action.busy} onChange={e=>{setTemplateKey(e.target.value);setFieldValues({});}}>
   <option value="">{options||plainTicket?"普通工单（不使用模板）":templateError?"读取失败":"正在读取工单模板…"}</option>
   {options?.templates.map(t=><option key={t.key} value={t.key}>{t.title} · v{t.version}</option>)}
  </select></Field>
  {template&&options&&<TicketFields key={`${template.key}:${template.version}`}
   fields={template.fields.filter(f=>f.phase==="DISPATCH")} values={fieldValues}
   onChange={setFieldValues} packages={options.packages} onUploadingChange={setUploading}/>}
  {uploading&&<p className="muted small" role="status">附件上传中，请等待上传完成后再派单。</p>}
  {templateError&&<>
   {plainTicket?<p className="muted small" role="status">已选择普通工单，本次不使用模板。</p>:<Feedback error={`模板或素材读取失败（${templateError}）。请重试，或选择创建普通工单。`}/>}
   <div className="inline-actions">
    <button className="btn btn-sm" type="button" disabled={action.busy} onClick={retryOptions}>重新加载模板与素材</button>
    {!plainTicket&&<button className="btn btn-sm" type="button" onClick={continueWithoutTemplate}>不使用模板，继续创建普通工单</button>}
   </div>
  </>}
 </>;
 const supportStaff=people.filter(p=>["support","assistant"].includes(String(p.person_type)));
 const filteredBatchStaff=supportStaff.filter(p=>(!batchForm.groupName||String(p.group_name??"")===batchForm.groupName)&&(!batchForm.tagId||String(p.tag_ids??"").split(",").filter(Boolean).includes(batchForm.tagId)));
 const outsideFilter=supportStaff.filter(person=>batchSelected.includes(Number(person.id))&&!filteredBatchStaff.includes(person));
 const invalidBatch=batchSelected.length===0||batchSelected.length>100;
 function toggleBatchPerson(id:number){setBatchSelected(s=>s.includes(id)?s.filter(x=>x!==id):[...s,id]);}
 function selectAllBatchFiltered(){const ids=filteredBatchStaff.map(p=>Number(p.id));setBatchSelected(s=>Array.from(new Set([...s,...ids])));}
 useEffect(()=>{api<RecordRow[]>("people/assignees").then(setPeople).catch(()=>{});api<RecordRow[]>("people/groups").then(setGroups).catch(()=>{});api<RecordRow[]>("people/tags").then(setTags).catch(()=>{});},[]);
 useEffect(()=>{
  const params=new URLSearchParams(window.location.search);
  setFiltersReady(true);
  setCustomerScope(params.get("scope")==="customers");
  const linkedPage=Number(params.get("page")||1);
  if(Number.isSafeInteger(linkedPage)&&linkedPage>0)setPage(linkedPage);
  setQ(params.get("q")||"");setType(params.get("type")||"");setGroup(params.get("group")||"");
  setTag(params.get("tagId")||"");setPriority(params.get("priority")||"");setSlaState(params.get("sla")||"");
  if(params.get("sla")||params.get("priority")||params.get("group")||params.get("tagId"))setAdvanced(true);
  const linkedState=params.get("status");
  if(linkedState&&["PENDING","REWORK","SUBMITTED","COMPLETED","STOPPED","PAUSED","CANCELLED"].includes(linkedState))setState(linkedState);
  const batch=params.get("dispatchBatch");
  if(batch)setDispatchBatch(batch);
  const choices=params.get("customerIds")??params.get("customerId");
  if(choices){
   const ids=[...new Set(choices.split(",").map(Number))];
   const commentId=params.has("commentId")?Number(params.get("commentId")):null;
   setDispatch({ids,commentId});
  }
  const id=Number(params.get("task"));
  if(Number.isSafeInteger(id)&&id>0)void open(id);
  return ()=>{detailRequest.current++;};
 },[]);
 async function open(id:number){
  const request=++detailRequest.current;
  setReason("");setTransferTo("");setPauseReason("");
  const ticket=await action.run(async()=>{
   try{return await api<RecordRow>(`tasks/${id}`);}
   catch(error){
    if(error instanceof ApiError&&error.status===404){
     if(request===detailRequest.current)clearTaskLink(id);
     throw new Error("工单不存在或已删除");
    }
    throw error;
   }
  },"");
  if(ticket&&request===detailRequest.current){
   setDetail(ticket);setChosenPriority(String(ticket.priority));
  }
 }
 async function act(path:string,data?:unknown){
  if(!detail||action.busy)return;
  const ticket=await action.run(async()=>{
   if(data===undefined)await api(path,{method:"POST"});
   else await jsonPost(path,data);
   return api<RecordRow>(`tasks/${detail.id}`);
  },"工单已更新");
  if(ticket){setDetail(ticket);setChosenPriority(String(ticket.priority));void reload();}
 }
 async function deleteTicket(){
  if(!detail||action.busy)return;
  if(!window.confirm(`永久删除工单「${detail.title}」（${detail.task_no}）？`))return;
  const result=await action.run(()=>api(`tasks/${detail.id}?expectedVersion=${detail.version}`,{method:"DELETE"}),"工单已删除");
  if(result){
   clearTaskLink(Number(detail.id));
   setDetail(null);
   void reload();
  }
 }
 function closeDetail(){
  if(!detail||action.busy)return;
  clearTaskLink(Number(detail.id));
  action.reset();
  setDetail(null);
 }
 async function create(e:FormEvent){e.preventDefault();if(!readyToSend||action.busy)return;const created=await action.run(()=>jsonPost<RecordRow>("tickets",{title:ticket.title,description:ticket.description,assigneeId:Number(ticket.assigneeId),deadline:new Date(ticket.deadline).toISOString(),priority:ticket.priority,...(template?{templateKey:template.key,templateVersion:template.version,fieldValues}:{})}),"服务工单已创建");if(created){setNewTicket(false);reload();setDetail(created);setChosenPriority(String(created.priority));}}
 async function createBatchTickets(e:FormEvent){
  e.preventDefault();
  if(action.busy||invalidBatch||!readyToSend)return;
  const res=await action.run(()=>jsonPost<{created_count:number}>("tickets/batch",{
   title:batchForm.title,
   description:batchForm.description,
   assigneeIds:batchSelected,
   deadline:new Date(batchForm.deadline).toISOString(),
   priority:batchForm.priority,
   ...(template?{templateKey:template.key,templateVersion:template.version,fieldValues}:{}),
  }),"批量工单已下发");
  if(res){setBatchOpen(false);reload();}
 }
 let payload:RecordRow|null=null;try{if(detail?.payload_json)payload=typeof detail.payload_json==="string"?JSON.parse(String(detail.payload_json)):detail.payload_json as RecordRow;}catch{}
 const fieldLabels:Record<string,string>={notes:resultNotesLabel((payload?.template_snapshot as TicketSnapshot|undefined)?.template.fields).replace(/（必填）$/,"")};
 for(const field of ((payload?.template_snapshot as TicketSnapshot|undefined)?.template.fields??[]))fieldLabels[field.key]=field.label;
 const sla=detail?.sla as RecordRow|undefined;
 const lastReview=detail?.last_review as RecordRow|undefined;
 const delivery=detail?.customer_delivery as RecordRow|undefined;
 const commentSource=payload?.comment_source as RecordRow|undefined;
 function closeDispatch(){
  setDispatch(null);
  const url=new URL(window.location.href);
  ["customerId","customerIds","commentId"].forEach(key=>url.searchParams.delete(key));
  window.history.replaceState(window.history.state,"",url);
 }
 function showDispatch(batch:string,taskId:number|null){
  closeDispatch();setDispatchBatch(batch);setPage(1);setState("");setQ("");setType("");setGroup("");setTag("");setPriority("");setSlaState("");
  const url=new URL(window.location.href);url.searchParams.set("dispatchBatch",batch);["page","q","type","group","tagId","priority","sla","status"].forEach(key=>url.searchParams.delete(key));
  if(taskId!==null){url.searchParams.set("task",String(taskId));void open(taskId);}
  window.history.replaceState(window.history.state,"",url);
 }
 const [pauseReason,setPauseReason]=useState("");
 const [advanced,setAdvanced]=useState(false);
 function changeFilter(key:string,value:string,update:(value:string)=>void){
  detailRequest.current++;setPage(1);update(value);
  const url=new URL(window.location.href);url.searchParams.delete("page");
  if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
  window.history.replaceState(window.history.state,"",url);
 }
 function choosePage(next:number) {
  detailRequest.current++;setPage(next);const url=new URL(window.location.href);
  if(next===1)url.searchParams.delete("page");else url.searchParams.set("page",String(next));
  window.history.replaceState(window.history.state,"",url);
 }
 const isFiltered=Boolean(customerScope||q||state||type||group||tag||priority||slaState||dispatchBatch);
 const clearFilters=()=>{detailRequest.current++;setPage(1);setDispatchBatch("");setCustomerScope(false);const url=new URL(window.location.href);["scope","dispatchBatch","page","q","type","group","tagId","priority","sla","status"].forEach(key=>url.searchParams.delete(key));window.history.replaceState(window.history.state,"",url);setQ("");setState("");setType("");setGroup("");setTag("");setPriority("");setSlaState("");};
 return <div className={`st-ticket-workspace ${styles.tasks}`}><PageHeading eyebrow="3COOL / 工单队列" title="工单中心" description="在同一队列跟进任务、服务工单与 SLA。业务截止时间和 SLA 分开记录。" actions={<div className={`inline-actions ${styles.headingActions}`}><button className="btn" onClick={reload} disabled={loading}><RefreshCcw size={15}/> 刷新</button><a className="btn" href="/admin/customers">向客户派单</a><button type="button" className="btn" onClick={openBatch} disabled={action.busy}><Send size={15}/> 内部批量派单</button><button className="btn btn-primary" onClick={openCreate} disabled={action.busy}><Plus size={15}/> 新建服务工单</button></div>}/>
 {dispatch&&<CustomerDispatch ids={dispatch.ids} commentId={dispatch.commentId} onClose={closeDispatch} onCreated={showDispatch}/>}
 {dispatchBatch&&<p className="info-note" role="status">正在查看同一批次的客户工单 <button type="button" className="btn btn-link" onClick={clearFilters}>查看全部工单</button></p>}
 {!detail&&!newTicket&&!batchOpen&&!dispatch&&<Feedback error={action.error} message={action.message}/>}
 <PageFrame kind="workbench" label="工单队列"><div className="st-ticket-queue">
 <nav className="st-queue-tabs" aria-label="工单状态快捷筛选">{QUEUES.map(queue=><button type="button" key={queue.value} aria-pressed={state===queue.value} onClick={()=>changeFilter("status",queue.value,setState)}>{queue.label}</button>)}</nav>
 <div className="st-queue-toolbar">
  <div className="search-inline"><Search size={16} aria-hidden="true"/><input aria-label="搜索工单" type="search" value={q} onChange={e=>changeFilter("q",e.target.value,setQ)} placeholder="工单编号 / 标题 / 执行人 / 客户"/></div>
  <select aria-label="工单范围" className="filter-select" value={customerScope?"customers":""} onChange={e=>changeFilter("scope",e.target.value,value=>setCustomerScope(value==="customers"))}><option value="">全部工单</option><option value="customers">客户工单</option></select>
  <select aria-label="工单状态" className="filter-select" value={state} onChange={e=>changeFilter("status",e.target.value,setState)}><option value="">全部状态</option>{["PENDING","SUBMITTED","REWORK","COMPLETED","STOPPED","PAUSED","CANCELLED"].map(x=><option key={x} value={x}>{display(x)}</option>)}</select>
  <select aria-label="工单类型" className="filter-select" value={type} onChange={e=>changeFilter("type",e.target.value,setType)}><option value="">全部类型</option>{["PUBLISH","OFFICIAL_COMMENT","CONTACT_AUTHOR","CONTACT_ASSISTANT","FOLLOWUP","SERVICE_TICKET"].map(x=><option key={x} value={x}>{display(x,typeMap)}</option>)}</select>
  <button type="button" className="btn st-filter-toggle" aria-expanded={advanced} aria-controls="ticket-extra-filters" onClick={()=>setAdvanced(v=>!v)}><SlidersHorizontal size={15}/> 更多筛选{!advanced&&(group||tag||priority||slaState)?" · 已启用":""}</button>
  {isFiltered&&<button type="button" className="btn btn-link" onClick={clearFilters}>清除筛选</button>}
 </div>
 <div className="st-queue-toolbar st-extra-filters" id="ticket-extra-filters" hidden={!advanced}>
  <select aria-label="工单分组" className="filter-select" value={group} onChange={e=>changeFilter("group",e.target.value,setGroup)}><option value="">所有分组</option>{groups.map(g=><option key={String(g.id)}>{String(g.name)}</option>)}</select>
  <select aria-label="人员标签" className="filter-select" value={tag} onChange={e=>changeFilter("tagId",e.target.value,setTag)}><option value="">所有标签</option>{tags.map(t=><option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}</select>
  <select aria-label="工单优先级" className="filter-select" value={priority} onChange={e=>changeFilter("priority",e.target.value,setPriority)}><option value="">全部优先级</option><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select>
  <select aria-label="SLA 状态" className="filter-select" value={slaState} onChange={e=>changeFilter("sla",e.target.value,setSlaState)}><option value="">全部 SLA</option><option value="OPEN_BREACHED">未结 SLA 超时</option><option value="BREACHED">已违约</option><option value="AT_RISK">临近时限</option><option value="ON_TRACK">正常</option><option value="MET">已关闭</option><option value="CLOCK_PAUSED">SLA 已暂停</option></select>
 </div>
 <div className="st-queue-results" aria-busy={loading}>
 {loading?<p className="st-queue-note muted" role="status">正在查询工单…</p>:error?<div className="st-queue-note"><Feedback error={error}/><button className="btn" type="button" onClick={reload}>重新查询</button></div>:rows.length===0?<Empty message={isFiltered?"没有符合当前筛选的工单。":"还没有工单，可新建服务工单或从应用消息建单。"}/>:<>
 <Table head={["工单","负责人 / 分组","优先级","状态","SLA","业务截止","操作"]} rows={rows.map(t=>[
  <div className="st-ticket-name" key="title"><b>{String(t.title)}</b><div className="muted small"><span className="code">{String(t.task_no)}</span> · {display(t.type,typeMap)}{t.customer_name ? ` · ${t.customer_name}` : ""}</div>{Boolean(t.delivery_state)&&<small>{customerDeliveryLabel(t.delivery_state,t.stop_state)}</small>}</div>,
  <div key="person">{String(t.assignee_name??"未分配")}<div className="muted small">{String(t.group_name??"未分组")}</div></div>,
  <span key="pr" className={`tiny-tag priority-${String(t.priority).toLowerCase()}`}>{t.priority?display(t.priority):"—"}</span>,<Status key="status" value={t.status}/>,<Status key="sla" value={t.sla_state}/>,<DateCell key="due" value={t.due_at}/>,<button className="btn btn-sm" key="open" disabled={action.busy} onClick={()=>open(Number(t.id))}>查看/处理</button>
 ])}/>
 <ul className="st-mobile-tickets" aria-label="工单列表">{rows.map(t=><li key={String(t.id)}>
  <div className="st-mobile-ticket-top"><span className="code">{String(t.task_no)}</span><span className="st-mobile-ticket-states"><Status value={t.status}/><Status value={t.sla_state}/></span></div>
  <b>{String(t.title)}</b><span className="muted">{display(t.type,typeMap)} · {t.priority?display(t.priority):"—"} · {String(t.assignee_name??"未分配")}{t.customer_name ? ` · ${t.customer_name} · ${customerDeliveryLabel(t.delivery_state,t.stop_state)}` : ""}</span>
  <div className="st-mobile-ticket-foot"><span>截止：<DateCell value={t.due_at}/></span><button type="button" className="btn btn-sm" disabled={action.busy} onClick={()=>open(Number(t.id))}>查看/处理</button></div>
 </li>)}</ul><p className="st-mobile-count muted" role="status"><ListTodo size={15}/> 本页 {rows.length} 条</p>
 </>}
 {!loading&&!error&&<DirectoryPages page={page} size={pageSize} rows={rows} onPage={choosePage}/>}
 </div></div></PageFrame>
 {newTicket&&<Modal title="新建服务工单" onClose={closeDraft}><form onSubmit={create}>
 <Field label="工单标题"><input required maxLength={240} value={ticket.title} onChange={e=>setTicket(v=>({...v,title:e.target.value}))}/></Field>
 <Field label="详细内容"><textarea required maxLength={3000} rows={4} value={ticket.description} onChange={e=>setTicket(v=>({...v,description:e.target.value}))}/></Field>
 <div className="form-grid"><Field label="工单负责人（客服或官方助理）"><select required value={ticket.assigneeId} onChange={e=>setTicket(v=>({...v,assigneeId:e.target.value}))}><option value="">选择人员</option>{people.filter(p=>["support","assistant"].includes(String(p.person_type))).map(p=><option key={String(p.id)} value={String(p.id)}>{String(p.name)} · {String(p.group_name)}</option>)}</select></Field>
 <Field label="优先级"><select value={ticket.priority} onChange={e=>setTicket(v=>({...v,priority:e.target.value}))}><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select></Field>
 <Field label="工单业务截止时间"><input required type="datetime-local" value={ticket.deadline} onChange={e=>setTicket(v=>({...v,deadline:e.target.value}))}/></Field></div>
 {templatePicker}
 <div className="info-note">创建时将按工单类型和优先级快照 SLA，业务截止时间与 SLA 解决时限分别记录。</div>
 <Feedback error={action.error} message={action.message}/><div className="form-actions"><button type="button" className="btn" onClick={closeDraft} disabled={action.busy}>取消</button><SubmitButton busy={action.busy} disabled={!readyToSend}>创建并下发</SubmitButton></div>
 </form></Modal>}
 {batchOpen&&<Modal title="批量派发服务工单" onClose={closeDraft}><form onSubmit={createBatchTickets}>
 <Field label="工单标题"><input required maxLength={240} value={batchForm.title} onChange={e=>setBatchForm(v=>({...v,title:e.target.value}))} placeholder="例如 本周客诉巡检工单"/></Field>
 <Field label="详细内容"><textarea required maxLength={3000} rows={3} value={batchForm.description} onChange={e=>setBatchForm(v=>({...v,description:e.target.value}))}/></Field>
 <div className="form-grid">
  <Field label="优先级"><select value={batchForm.priority} onChange={e=>setBatchForm(v=>({...v,priority:e.target.value}))}><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select></Field>
  <Field label="工单业务截止时间"><input required type="datetime-local" value={batchForm.deadline} onChange={e=>setBatchForm(v=>({...v,deadline:e.target.value}))}/></Field>
 </div>
 <Field label={`按分组或标签筛选执行人（在用客服/官方助理 · 符合 ${filteredBatchStaff.length} 人 · 已选 ${batchSelected.length} 人）`}>
  <div className="form-grid" style={{marginBottom:8}}>
   <select aria-label="批量派单分组筛选" className="filter-select" value={batchForm.groupName} onChange={e=>setBatchForm(v=>({...v,groupName:e.target.value}))}><option value="">全部分组</option>{groups.map(g=><option key={String(g.id)} value={String(g.name)}>{String(g.name)}</option>)}</select>
   <select aria-label="批量派单标签筛选" className="filter-select" value={batchForm.tagId} onChange={e=>setBatchForm(v=>({...v,tagId:e.target.value}))}><option value="">全部标签</option>{tags.map(t=><option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}</select>
  </div>
  <div className="inline-actions" style={{marginBottom:8}}>
   <button type="button" className="btn btn-sm" onClick={selectAllBatchFiltered} disabled={filteredBatchStaff.length===0}>全选当前筛选 ({filteredBatchStaff.length})</button>
   <button type="button" className="btn btn-sm" onClick={()=>setBatchSelected([])} disabled={batchSelected.length===0}>清空已选</button>
  </div>
  {outsideFilter.length>0&&<div className={styles.outside} role="status">
   <span>以下 {outsideFilter.length} 人不在当前筛选内，仍会收到工单</span>
   <button className="btn-link" type="button" onClick={()=>setBatchSelected(old=>old.filter(id=>filteredBatchStaff.some(p=>Number(p.id)===id)))}>仅保留当前筛选</button>
   <p>{outsideFilter.map(p=>String(p.name)).join("、")}</p>
  </div>}
  <div className="multi-picker">{filteredBatchStaff.map(p=><label key={String(p.id)} className="person-choice"><input type="checkbox" checked={batchSelected.includes(Number(p.id))} onChange={()=>toggleBatchPerson(Number(p.id))}/><span>{String(p.person_no)} · {String(p.name)} <small>{String(p.group_name??"未分组")}{p.tag_names?` · ${String(p.tag_names)}`:""}</small></span></label>)}{filteredBatchStaff.length===0&&<p className="muted small">当前分组/标签下无可用客服或官方助理。</p>}</div>
 </Field>
 {templatePicker}
 <div className="info-note">将为每位已选执行人生成独立工单及 SLA 计时，并自动进入通知投递队列（单次最多 100 人）。</div>
 {batchSelected.length>100&&<Feedback error={`已选 ${batchSelected.length} 人，单次最多派发 100 人，请减少选择。`}/>}
 <Feedback error={action.error} message={action.message}/><div className="form-actions"><button type="button" className="btn" onClick={closeDraft} disabled={action.busy}>取消</button><SubmitButton busy={action.busy} disabled={invalidBatch||!readyToSend}><Send size={15}/> 批量派发 {batchSelected.length} 条工单</SubmitButton></div>
 </form></Modal>}
 {detail&&<Modal title={`工单详情 · ${String(detail.task_no)}`} onClose={closeDetail}>
 <div className="detail-list">{[["工单名称",detail.title],["工单类型",display(detail.type,typeMap)],["状态",display(detail.status)],["执行人员",detail.assignee_name],["优先级",display(detail.priority)],["业务截止时间",formatDate(detail.due_at)]].map(([k,v])=><div className="detail-field" key={String(k)}><label>{String(k)}</label><strong>{String(v)}</strong></div>)}</div>
 {delivery&&<><h3 className="section-label">企微客户投递</h3><div className="info-note">
 <b>{customerDeliveryLabel(delivery.group_state==="SENDING"&&delivery.delivery_state==="QUEUED"?"SENDING":delivery.delivery_state,delivery.stop_state)}</b>
 <p><a className="link-blue" href={`/admin/customers/${detail.customer_id}`}>{String((detail.customer as RecordRow)?.nickname)}</a> · 跟进成员 {String(delivery.sender_name)}</p>
 <p>{String(delivery.customer_message)}</p>{Boolean(delivery.sent_at)&&<p>企微发送时间 {formatDate(delivery.sent_at)}</p>}
 {Boolean(delivery.detail||delivery.poll_error)&&<p>{String(delivery.detail||delivery.poll_error)}</p>}
 {Boolean(delivery.stop_state)&&<p>{customerStopLabels[String(delivery.stop_state)]}{delivery.stop_error ? ` · ${delivery.stop_error}` : ""}</p>}
 <div className="inline-actions">{["QUEUED","WAITING"].includes(String(delivery.group_state))&&<button type="button" className="btn btn-sm" disabled={action.busy} onClick={()=>act(`tasks/${detail.id}/customer-delivery/sync`,{})}>{delivery.group_state==="QUEUED"?"提交企微队列":"查询企微回执"}</button>}
 {delivery.group_state==="WAITING"&&Boolean(delivery.stop_needed)&&["REJECTED","UNKNOWN"].includes(String(delivery.stop_state))&&<button type="button" className="btn btn-sm" disabled={action.busy} onClick={()=>act(`tasks/${detail.id}/customer-delivery/sync`,{retryStop:true})}>重新申请停止群发</button>}
 {Boolean(delivery.can_redispatch)&&["PENDING","REWORK"].includes(String(detail.status))&&<button type="button" className="btn btn-sm" disabled={action.busy} onClick={()=>act(`tasks/${detail.id}/customer-delivery/redispatch`,{})}>重新派送给该客户</button>}
 <a className="link-blue" href={`/admin/tasks?dispatchBatch=${delivery.batch_id}`}>查看同批工单</a></div></div></>}
 {commentSource&&<div className="info-note"><b>原评论 · {String(commentSource.nickname)}</b><p>{String(commentSource.content)}</p>{Boolean(commentSource.comment_url)&&<a href={String(commentSource.comment_url)} className="link-blue" target="_blank" rel="noopener noreferrer">打开原评论</a>}</div>}
 {sla&&<><h3 className="section-label">SLA 计时与处理情况</h3><div className="info-note"><b>{String(sla.policy_name)}</b> · {String(sla.calendar_mode)}<div className="detail-list" style={{marginTop:12}}>{[["响应应在",formatDate(sla.response_due_at)],["实际响应",formatDate(sla.first_response_at)],["解决应在",formatDate(sla.resolution_due_at)],["已解决",formatDate(sla.resolved_at)],["响应违约",sla.response_breached_at?"是":"否"],["解决违约",sla.resolution_breached_at?"是":"否"],["暂停次数",sla.pause_count??0],["响应升级级别",sla.response_escalation_level??0],["解决升级级别",sla.resolution_escalation_level??0]].map(([k,v])=><div className="detail-field" key={String(k)}><label>{String(k)}</label><strong>{String(v)}</strong></div>)}</div></div></>}
 {detail.content!=null&&<><h3 className="section-label">下发内容</h3><div className="info-note"><b>{String((detail.content as RecordRow).title)}</b><p>{String((detail.content as RecordRow).body)}</p></div></>}
 {payload?.template_snapshot!=null&&<DispatchSnapshot snapshot={payload.template_snapshot as TicketSnapshot}/>}
 {payload&&<><h3 className="section-label">工单说明与附加信息</h3><div className="info-note">{payload.description?<p>{String(payload.description)}</p>:<p className="muted">无补充说明</p>}{Object.entries(payload).filter(([key,value])=>!["description","template_snapshot","comment_source"].includes(key)&&value!==null&&value!==undefined&&value!=="").length>0&&<div className="detail-list" style={{marginTop:10}}>{Object.entries(payload).filter(([key,value])=>!["description","template_snapshot","comment_source"].includes(key)&&value!==null&&value!==undefined&&value!=="").map(([key,value])=><div className="detail-field" key={key}><label>{key}</label><strong>{typeof value==="object"?JSON.stringify(value):String(value)}</strong></div>)}</div>}</div></>}
 {detail.work!=null&&<a className="link-blue" href={String((detail.work as RecordRow).work_url)} target="_blank" rel="noopener noreferrer">人工核验作品 <ExternalLink size={13}/></a>}
 {detail.customer!=null&&<p className="muted">客户：{String((detail.customer as RecordRow).nickname)} · {display((detail.customer as RecordRow).status)}</p>}
 {detail.status==="REWORK"&&lastReview?.action==="REJECT"&&<div className="info-note" role="status"><b>最近一次退回</b> · {String(lastReview.actor_name||"系统")} · {formatDate(lastReview.created_at)}<p>退回原因：{String(lastReview.reason||"未填写")}</p></div>}
 <h3 className="section-label">历史提交</h3>{(detail.submissions as RecordRow[]||[]).length===0?<p className="muted">暂无提交</p>:(detail.submissions as RecordRow[]).map(s=><div className="record-card" key={String(s.id)}><b>第 {String(s.revision)} 次</b> · {{PENDING:"待审核",SUBMITTED:"待审核",APPROVED:"已通过",REJECTED:"已退回",REWORK:"需返工"}[String(s.review_status)]||display(s.review_status)}<div className="meta">{formatDate(s.submitted_at)}</div><SubmissionBody raw={s.payload_json} labels={fieldLabels}/>{s.attachment_id!=null&&<a className="link-blue" href={`/api/proxy/attachments/${s.attachment_id}`} target="_blank" rel="noreferrer">查看附件（管理权限）</a>}</div>)}
 {detail.status==="SUBMITTED"&&<><h3 className="section-label">审核处理</h3><Field label="退回原因"><textarea value={reason} onChange={e=>setReason(e.target.value)} placeholder="驳回时必填"/></Field><div className="inline-actions"><button className="btn btn-primary" onClick={()=>act(`tasks/${detail.id}/review`,{decision:"APPROVE"})} disabled={action.busy}><Check size={15}/> 审核通过</button><button className="btn btn-danger" onClick={()=>act(`tasks/${detail.id}/review`,{decision:"REJECT",reason})} disabled={action.busy||!reason.trim()}><RotateCcw size={15}/> 退回</button></div></>}
 {sla&&["PENDING","REWORK","SUBMITTED","PAUSED"].includes(String(detail.status))&&<><h3 className="section-label">SLA 暂停 / 恢复</h3>{sla.paused_at?<><div className="info-note"><b>当前已暂停</b> · {formatDate(sla.paused_at)}<p>{String(sla.pause_reason||"—")}</p></div><button type="button" className="btn btn-primary mt12" disabled={action.busy} onClick={()=>act("tasks/"+detail.id+"/sla/resume")}>恢复 SLA 时钟</button></>:<><Field label="暂停原因"><textarea maxLength={300} value={pauseReason} onChange={e=>setPauseReason(e.target.value)} placeholder="例如 等待必要资料"/></Field><button type="button" className="btn" disabled={action.busy||!pauseReason.trim()||Boolean(sla.response_breached_at||sla.resolution_breached_at)} onClick={()=>act("tasks/"+detail.id+"/sla/pause",{reason:pauseReason})}>暂停 SLA 时钟</button></>}<p className="muted small mt8">暂停期间不可提交或审核；业务截止时间不变，既有违约不可清除。</p></>}
 {["PENDING","REWORK"].includes(String(detail.status))&&<><h3 className="section-label">变更优先级与 SLA</h3><div className="inline-actions"><select aria-label="新的优先级" className="filter-select" value={chosenPriority} onChange={e=>setChosenPriority(e.target.value)}><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select><button className="btn" disabled={action.busy||chosenPriority===String(detail.priority)||Boolean(sla?.pause_count)} onClick={()=>act(`tasks/${detail.id}/priority`,{priority:chosenPriority})}>更新 SLA</button></div></>}
 {["PENDING","REWORK","PAUSED"].includes(String(detail.status))&&<><h3 className="section-label">转派或取消</h3><Field label="新执行人员"><select value={transferTo} onChange={e=>setTransferTo(e.target.value)}><option value="">请选择</option>{people.map(p=><option key={String(p.id)} value={String(p.id)}>{String(p.name)} · {display(p.person_type,typeMap)}</option>)}</select></Field><Field label="转派原因"><input value={reason} onChange={e=>setReason(e.target.value)} placeholder="说明变更原因"/></Field><div className="inline-actions"><button className="btn" disabled={action.busy||!transferTo||reason.length<2} onClick={()=>act(`tasks/${detail.id}/transfer`,{assigneeId:Number(transferTo),reason})}><ArrowRightLeft size={15}/> 转派</button><button className="btn btn-danger" disabled={action.busy} onClick={()=>{if(confirm("确认取消该工单？取消后执行人不能再提交。"))act(`tasks/${detail.id}/cancel`);}}><Ban size={15}/> 取消工单</button></div></>}
 <Feedback error={action.error} message={action.message}/>
 <div className="form-actions"><button type="button" className="btn btn-danger" onClick={deleteTicket} disabled={action.busy}><Trash2 size={15} aria-hidden="true"/> 删除工单</button></div>
 </Modal>}
 </div>;
}
