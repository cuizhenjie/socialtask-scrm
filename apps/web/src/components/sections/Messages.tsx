"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import {ArrowLeft,ArrowUpRight,ChevronDown,RefreshCcw,Send,MessageCircle,ClipboardPlus,Search,UserRound,UsersRound,ShieldCheck,Info,Headphones,X} from "lucide-react";
import {api,ApiError,jsonPost,dateInputFuture,type RecordRow,formatDate,display} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {InternalBroadcast} from "./InternalBroadcast";
import {NoticeCardPreview} from "./NoticeCardPreview";
import {requestId as newRequestId} from "@/lib/request-id";
import {ConversationComposer,emptyReplyDraft,type ReplyContent,type ReplyDraft} from "./ConversationComposer";
import {ConversationMessageBody} from "./ConversationMedia";
import {LinkedTicketCard,WecomTicketCard} from "./WecomTicketCard";
import type {InboxCard} from "@/lib/wecom-inbox-card";
import {PageFrame} from "@/components/DesignSystem";
import {TicketFields,type TicketTemplate} from "@/components/TicketFields";
import {Feedback,Table,Status,DateCell,Modal,Field,SubmitButton,Empty} from "@/components/Ui";
const isGroup=(row:RecordRow)=>row.channel==="WECOM_BOT"&&row.bot_chat_type==="group";
const memberName=(row:RecordRow)=>String(row.person_name||row.peer_userid||"内部成员");
const initial=(row:RecordRow)=>isGroup(row)?"群":Array.from(memberName(row).trim())[0]?.toUpperCase()||"?";
function channelLabel(row:RecordRow){
 if(row.channel!=="WECOM_BOT")return "自建应用";
 const kind=isGroup(row)?"机器人群聊":"机器人单聊";
 return row.current_bot===false?"历史"+kind:kind;
}
const deliveryLabel:Record<string,string>={
 PENDING:"已入队 · 等待发送",SENDING:"发送中",SENT:"平台接口已接受（非已读）",ACCEPTED:"平台接口已接受（非已读）",
 FAILED:"发送失败",UNKNOWN:"结果未知 · 勿重复发送",NOT_CONFIGURED:"未发送 · 请核对配置与绑定",REDACTED:"正文已清理",
};
const messageTime=(value:unknown)=>new Date(typeof value==="number"?value:String(value)).getTime()||0;
const messageOrder=(a:RecordRow,b:RecordRow)=>Number(a.id)-Number(b.id);
// A reselected file has a new JS identity. Recover the original receipt if its bytes match.
async function sameReply(previous:ReplyContent, next:ReplyContent) {
 if(previous.type==="text"||next.type==="text")return previous.type==="text"&&next.type==="text"&&previous.text===next.text;
 if(previous.type!==next.type||previous.file.name!==next.file.name||previous.file.size!==next.file.size)return false;
 if(previous.file===next.file)return true;
 const [oldBytes,newBytes]=await Promise.all([previous.file.arrayBuffer(),next.file.arrayBuffer()]);
 const bytes=new Uint8Array(newBytes);
 return new Uint8Array(oldBytes).every((value,index)=>value===bytes[index]);
}
const sessionLost=(error:unknown)=>error instanceof ApiError && (error.status===401||error.status===403);
const accessLost=(error:unknown)=>sessionLost(error)||(error instanceof ApiError&&error.status===404);
type InboxMessage = RecordRow & { card?: InboxCard | null; linked_tickets?: RecordRow[] };
function ChatMessage({message,thread,mediaEnabled,localFile,onTicket}:{message:InboxMessage;thread:RecordRow;mediaEnabled:boolean;localFile?:File;onTicket:()=>void}){
 const outgoing=message.direction==="OUTBOUND",redacted=message.delivery_status==="REDACTED";
 const sender=String(message.sender_userid||(isGroup(thread)?"群成员":memberName(thread)));
 const source=outgoing?(deliveryLabel[String(message.delivery_status)]||"发送记录"):thread.channel==="WECOM_BOT"?sender:"企业微信回调";
 const card=redacted?null:message.card;
 const related=redacted?[]:(message.linked_tickets??[]).filter(ticket=>
   !card||String(ticket.id)===String(message.source_ticket_id)||String(ticket.id)!==String(message.bot_task_id));
 return <><div className={`chat-line ${outgoing?"outbound":"inbound"}`}>
   {!outgoing&&<span className="chat-avatar">{Array.from(sender)[0]||"?"}</span>}
   <div className="chat-message">
     <small className="chat-source">{source} · {String(message.message_type)}</small>
     {outgoing&&card?<WecomTicketCard card={card} taskId={message.notification_task_id}/>
       :<div className="chat-bubble"><ConversationMessageBody message={message} thread={thread} mediaEnabled={mediaEnabled} localFile={localFile}/></div>}
     {related.map(ticket=><LinkedTicketCard key={String(ticket.id)} ticket={ticket}/>)}
     <small className="chat-time">{formatDate(message.message_at)}
       {!outgoing&&!redacted&&message.source_ticket_id==null&&<button type="button" className="link-blue" onClick={onTicket} aria-label={`从消息 #${message.id} 建单`}> · 以此消息建单</button>}
     </small>
   </div>
   {outgoing&&<span className="chat-avatar outbound-avatar">ST</span>}
 </div>
 {!outgoing&&card&&<div className="chat-line outbound">
   <div className="chat-message"><small className="chat-source">工单助手 · 生成的回复卡片</small>
     <WecomTicketCard card={card} taskId={message.bot_task_id}/>
   </div><span className="chat-avatar outbound-avatar">ST</span>
 </div>}</>;
}
function ConversationDetails({thread}:{thread:RecordRow}){
 const group=isGroup(thread);
 return <section className="context-card">
  <h2>{group?<UsersRound size={17}/>:<UserRound size={17}/>} {group?"群聊信息":"成员信息"}</h2>
  <div className="context-member"><span className="inbox-avatar">{initial(thread)}</span>
    <div><b>{memberName(thread)}</b><span className={`context-binding ${thread.person_id?"bound":""}`}>{group?"群聊":thread.person_id?"已关联人员档案":"未关联人员"}</span></div>
  </div><dl className="context-details">
    <div><dt>会话渠道</dt><dd>{channelLabel(thread)}</dd></div>
    <div><dt>{group?"群聊 ChatID":"企业微信 UserID"}</dt><dd>{String(thread.peer_userid||"—")}</dd></div>
    {!group&&<><div><dt>所属分组</dt><dd>{String(thread.group_name||"—")}</dd></div><div><dt>人员档案</dt><dd>{thread.person_id?`#${thread.person_id}`:"未关联"}</dd></div></>}
    <div><dt>最近消息时间</dt><dd>{formatDate(thread.last_message_at)}</dd></div>
  </dl>{!group&&<Link href="/admin/people" className="btn context-link">企微组织架构 <ArrowUpRight size={14}/></Link>}
 </section>;
}
export default function Messages(){
 const[tab,setTab]=useState<"inbox"|"outbox">("inbox"),[q,setQ]=useState(""),[thread,setThread]=useState<RecordRow|null>(null),[messages,setMessages]=useState<RecordRow[]>([]),[threads,setThreads]=useState<RecordRow[]>([]);
 const[loading,setLoading]=useState(true),[error,setError]=useState(""),[drafts,setDrafts]=useState<Record<string,ReplyDraft>>({}),[config,setConfig]=useState<RecordRow|null>(null);
 const[unreadOnly,setUnreadOnly]=useState(false),[mobileThread,setMobileThread]=useState(false);
 const[people,setPeople]=useState<RecordRow[]>([]),[createTicket,setCreateTicket]=useState(false),[ticket,setTicket]=useState({title:"",description:"",assigneeId:"",priority:"NORMAL",deadline:"",sourceMessageId:null as unknown});
 const [broadcast,setBroadcast]=useState(false),[isAdmin,setIsAdmin]=useState(false),[broadcastResult,setBroadcastResult]=useState("");
 const outbox=useRows("notifications"),action=useAction();
 const selection=useRef({id:"",version:0}),listRequest=useRef(0),stream=useRef<HTMLDivElement>(null),backButton=useRef<HTMLButtonElement>(null),previousItem=useRef<HTMLButtonElement|null>(null);
 const historyRequests=useRef(new Map<string,number>());
 const historyRevision=useRef({id:"",value:""});
 const readThrough=useRef(new Map<string,string>());
 const followLatest=useRef(true);
 const unlistedReplies=useRef(new Map<string,Map<string,RecordRow>>());
 const[threadReady,setThreadReady]=useState(false),[threadLoading,setThreadLoading]=useState(false);
 const[related,setRelated]=useState<RecordRow[]>([]),[relatedBusy,setRelatedBusy]=useState(false),[relatedError,setRelatedError]=useState("");
 const relatedRequest=useRef(0),templateRequest=useRef(0),ticketSubmitting=useRef(false);
 const[ticketConversation,setTicketConversation]=useState("");
 const[templates,setTemplates]=useState<TicketTemplate[]>([]),[packages,setPackages]=useState<RecordRow[]>([]),[templateKey,setTemplateKey]=useState(""),[templateBusy,setTemplateBusy]=useState(false),[templateError,setTemplateError]=useState("");
 const[fieldValues,setFieldValues]=useState<Record<string,string|number|boolean>>({});
 const template=templates.find(t=>t.key===templateKey);
 const[detailsOpen,setDetailsOpen]=useState(false);
 const sending=useRef(new Set<string>());
 const mediaReceipts=useRef(new Map<string,{threadId:string;file:File}>());
 const accessVersion=useRef(new Map<string,number>());
 const inboxVersion=useRef(0);
 const requests=useRef(new Map<string,{content:ReplyContent;requestId:string}>());
 const[channel,setChannel]=useState("");
 const[showLatest,setShowLatest]=useState(false);
 const[ticketUploading,setTicketUploading]=useState(false);
 const searchBox=useRef<HTMLInputElement>(null);
 const foregroundHistory=useRef(new Map<string,number>());
 const bot=thread?.channel==="WECOM_BOT",group=Boolean(thread&&isGroup(thread));
 const canCompose=Boolean(threadReady&&(bot?config?.bot_configured&&thread?.current_bot&&(group||thread?.person_id):config?.outbound_enabled&&thread?.person_id));
 const mediaEnabled=Boolean(bot?config?.bot_configured:config?.media_enabled);
 const composeHint=!threadReady?(threadLoading?"正在读取会话…":"请刷新当前会话"):bot
   ? !config?.bot_configured?"机器人通道尚未配置":!thread?.current_bot?"会话属于其他机器人":"请关联在用成员以回复单聊"
   : "仅已关联人员且开启应用出站时可回复";
 async function loadRelated(id:string,version:number){
   const request=++relatedRequest.current;setRelatedBusy(true);setRelatedError("");
   const current=()=>selection.current.id===id&&selection.current.version===version&&relatedRequest.current===request;
   try{const rows=await api<RecordRow[]>(`wecom/inbox/conversations/${id}/tickets`);if(current())setRelated(rows);}
   catch(e){if(current()){
     if(accessLost(e)){forgetThread(id,e);setError("此会话已不可访问，请刷新会话列表。");}
     else setRelatedError((e as Error).message);
   }}
   finally{if(current())setRelatedBusy(false);}
 }
 async function loadInbox(filter=channel,search=q){
   const request=++listRequest.current;setLoading(true);setError("");
   const active=selection.current;
   try{
     const query=new URLSearchParams();
     if(search.trim())query.set("q",search.trim());
     if(filter)query.set("channel",filter);
     const [list,channelConfig]=await Promise.allSettled([
       api<RecordRow[]>("wecom/inbox/conversations?"+query),api<RecordRow>("wecom/config")
     ]);
     if(request!==listRequest.current)return;
     // A simultaneous list failure must not mask a denied configuration request.
     if(channelConfig.status==="rejected"&&sessionLost(channelConfig.reason))throw channelConfig.reason;
     if(list.status==="rejected")throw list.reason;
     if(channelConfig.status==="rejected")throw channelConfig.reason;
     setThreads(list.value);
     // A search or a limited page can hide a valid conversation. Keep its draft and retry receipt.
     if(active.id&&active===selection.current&&!list.value.some(row=>String(row.id)===active.id))hideThread();
     setConfig(channelConfig.value);return list.value;
   }catch(e){if(request===listRequest.current){
     if(sessionLost(e))forgetInbox();
     else if(accessLost(e)){hideThread();setThreads([]);}
     setError((e as Error).message);
   }}
   finally{if(request===listRequest.current)setLoading(false);}
 }
 useEffect(()=>{loadInbox();api<RecordRow>("me").then(user=>setIsAdmin(user.role==="admin")).catch(()=>{});api<RecordRow[]>("people/assignees").then(setPeople).catch(()=>{});},[]);
 function updatePreview(id:string,last:RecordRow,fromReceipt=false){
   function preview(row:RecordRow) {
     const newer=messageTime(last.message_at)>=messageTime(row.last_message_at);
     if(fromReceipt&&!newer)return row;
     return {...row,last_message:last.content,last_message_at:newer?last.message_at:row.last_message_at};
   }
   setThreads(items=>items.map(item=>String(item.id)===id?preview(item):item).sort((a,b)=>messageTime(b.last_message_at)-messageTime(a.last_message_at)));
   if(selection.current.id===id)setThread(row=>row&&String(row.id)===id?preview(row):row);
 }
 // Keep committed POST receipts until a history page includes them or its window moves past them.
 function reconcileHistory(id:string,rows:RecordRow[]){
   const pending=unlistedReplies.current.get(id);
   if(!pending)return rows;
   for(const row of rows)pending.delete(String(row.id));
   const oldest=rows.at(-1);
   if(rows.length===200&&oldest){
     for(const [key,reply] of pending)if(messageOrder(reply,oldest)<0)pending.delete(key);
   }
   if(pending.size)return [...rows,...pending.values()].sort((a,b)=>messageOrder(b,a));
   unlistedReplies.current.delete(id);
   return rows;
 }
 function rememberReply(id:string,reply:RecordRow){
   if(!/^\d+$/.test(String(reply.id))||String(reply.conversation_id)!==id||reply.direction!=="OUTBOUND"||
       typeof reply.message_type!=="string"||typeof reply.delivery_status!=="string")return false;
   const key=String(reply.id);
   const pending=unlistedReplies.current.get(id)??new Map<string,RecordRow>();
   pending.set(key,reply);
   unlistedReplies.current.set(id,pending);
   updatePreview(id,reply,true);
   if(selection.current.id===id){
     setMessages(rows=>selection.current.id!==id||rows.some(row=>String(row.id)===key)?rows:[...rows,reply].sort(messageOrder));
   }
   return true;
 }
 function hideThread(){
   selection.current={id:"",version:selection.current.version+1};
   setThread(null);setMessages([]);setRelated([]);setThreadReady(false);setThreadLoading(false);
   setMobileThread(false);setDetailsOpen(false);setCreateTicket(false);setTicketConversation("");setTicketUploading(false);
 }
 function forgetInbox(){
   // Invalidate replies from hidden threads too, including uploads still awaiting a receipt.
   ++inboxVersion.current;++listRequest.current;++relatedRequest.current;++templateRequest.current;
   hideThread();setThreads([]);setLoading(false);setConfig(null);setDrafts({});
   setTicket({title:"",description:"",assigneeId:"",priority:"NORMAL",deadline:"",sourceMessageId:null});
   setFieldValues({});setPackages([]);setTemplates([]);
   historyRevision.current={id:"",value:""};
   historyRequests.current.clear();foregroundHistory.current.clear();readThrough.current.clear();
   unlistedReplies.current.clear();requests.current.clear();sending.current.clear();
   mediaReceipts.current.clear();accessVersion.current.clear();previousItem.current=null;
 }
 function captureAccess(id:string){
   const inbox=inboxVersion.current,version=accessVersion.current.get(id);
   return ()=>inboxVersion.current===inbox&&accessVersion.current.get(id)===version;
 }
 function forgetThread(id:string,error:unknown){
   if(sessionLost(error)){forgetInbox();return;}
   ++listRequest.current;setLoading(false);
   accessVersion.current.set(id,(accessVersion.current.get(id)??0)+1);
   historyRequests.current.set(id,(historyRequests.current.get(id)??0)+1);
   foregroundHistory.current.delete(id);
   if(historyRevision.current.id===id)historyRevision.current={id:"",value:""};
   unlistedReplies.current.delete(id);
   readThrough.current.delete(id);
   requests.current.delete(id);
   sending.current.delete(id);
   for(const [message,entry] of mediaReceipts.current)if(entry.threadId===id)mediaReceipts.current.delete(message);
   setDrafts(current=>{const next={...current};delete next[id];return next;});
   setThreads(rows=>rows.filter(row=>String(row.id)!==id));
   if(selection.current.id===id)hideThread();
 }
 async function loadHistory(id:string,quiet=false,signal?:AbortSignal){
   if(quiet&&foregroundHistory.current.has(id))return false;
   const authorized=captureAccess(id);
   const request=(historyRequests.current.get(id)??0)+1;
   historyRequests.current.set(id,request);
   if(!quiet)foregroundHistory.current.set(id,request);
   const latest=()=>authorized()&&historyRequests.current.get(id)===request;
   const current=()=>latest()&&selection.current.id===id;
   if(current()&&!quiet)setThreadLoading(true);
   try{
     const previous=quiet&&historyRevision.current.id===id?historyRevision.current.value:"";
     const result=await api<RecordRow[]|{revision:string;messages:RecordRow[]|null}>(`wecom/inbox/conversations/${id}/messages`,{signal,headers:{"x-socialtask-history-revision":previous||"none"}});
     if(signal?.aborted||!latest())return false;
     // Older servers ignore the opt-in header and return the original array.
     const page=Array.isArray(result)?result:result.messages;
     if(page===null)return false;
     const revision=Array.isArray(result)?"":result.revision;
     for(const row of page)if(row.delivery_status==="REDACTED")mediaReceipts.current.delete(String(row.id));
     if(!current()){
       if(page[0])updatePreview(id,page[0],true);
       return false;
     }
     const rows=reconcileHistory(id,page);
     if(rows[0])updatePreview(id,rows[0]);
     const newestInbound=String(rows.find(row=>row.direction==="INBOUND")?.id??"");
     setMessages(rows.reverse());setThreadReady(true);
     // The user may have switched tabs or returned to the mobile list during the fetch.
     if(document.hidden||!stream.current?.getClientRects().length)return true;
     if(quiet&&readThrough.current.get(id)===newestInbound){
       historyRevision.current={id,value:revision};
       return true;
     }
     await api(`wecom/inbox/conversations/${id}/read`,{method:"POST",signal});
     if(latest())readThrough.current.set(id,newestInbound);
     if(current()){historyRevision.current={id,value:revision};setThreads(t=>t.map(x=>String(x.id)===id?{...x,unread_count:0}:x));setThread(t=>t&&String(t.id)===id?{...t,unread_count:0}:t);}
     return true;
   }catch(e){
     if(latest()&&accessLost(e)){
       if(current()||sessionLost(e))setError("此会话已不可访问，请刷新会话列表。");
       forgetThread(id,e);
     }else if(current()&&!quiet)setError((e as Error).message);
     return false;
   }
   finally{
     if(authorized()&&foregroundHistory.current.get(id)===request)foregroundHistory.current.delete(id);
     if(current())setThreadLoading(false);
   }
 }
 async function openThread(row:RecordRow,reveal=true){
   const id=String(row.id),version=selection.current.version+1;
   if(selection.current.id!==id){
     followLatest.current=true;setShowLatest(false);
     historyRevision.current={id:"",value:""};
     setThreadReady(false);setMessages(Array.from(unlistedReplies.current.get(id)?.values()??[]).sort(messageOrder));
     setRelated([]);setDetailsOpen(false);
   }
   selection.current={id,version};setThread(row);setError("");
   void loadRelated(id,version);
   if(reveal)setMobileThread(true);
   await loadHistory(id);
 }
 useEffect(()=>{if(mobileThread&&window.matchMedia("(max-width: 620px)").matches)backButton.current?.focus({preventScroll:true});},[mobileThread]);
 useEffect(()=>{if(threadReady&&followLatest.current&&stream.current)stream.current.scrollTop=stream.current.scrollHeight;},[threadReady,messages,tab,mobileThread]);
 const activeId=thread?String(thread.id):"";
 useEffect(()=>{
   if(tab!=="inbox"||!threadReady||!activeId)return;
   let stopped=false,delay=5000;
   let inFlight:AbortController|undefined;
   let timer:ReturnType<typeof setTimeout>|undefined;
   const mobileViewport=window.matchMedia("(max-width: 620px)");
   const visible=()=>!document.hidden&&selection.current.id===activeId&&(mobileThread||!mobileViewport.matches);
   function schedule(){
     if(!stopped&&!inFlight&&visible())timer=setTimeout(poll,delay);
   }
   async function poll(){
     if(stopped||inFlight||!visible())return;
     const controller=inFlight=new AbortController();
     const timeout=setTimeout(()=>controller.abort(),10000);
     try{
       const changed=await loadHistory(activeId,true,controller.signal);
       delay=changed?5000:Math.min(delay*2,30000);
     }finally{clearTimeout(timeout);inFlight=undefined;schedule();}
   }
   function visibility(){
     clearTimeout(timer);
     if(visible()){delay=5000;void poll();}
     else inFlight?.abort();
   }
   schedule();
   document.addEventListener("visibilitychange",visibility);
   mobileViewport.addEventListener("change",visibility);
   return ()=>{
     stopped=true;clearTimeout(timer);inFlight?.abort();
     document.removeEventListener("visibilitychange",visibility);
     mobileViewport.removeEventListener("change",visibility);
   };
 },[activeId,tab,threadReady,mobileThread]);
 async function refresh(){
   if(tab==="outbox"){await outbox.reload();return;}
   const version=selection.current.version;
   const rows=await loadInbox();
   if(!rows||!thread||selection.current.version!==version)return;
   const selected=rows.find(row=>String(row.id)===String(thread.id));
   if(selected)await openThread(selected,false);
 }
 function changeChannel(value:string){
   setChannel(value);hideThread();setThreads([]);
   void loadInbox(value);
 }
 function updateDraft(id:string, change:Partial<ReplyDraft>){
   setDrafts(current=>({...current,[id]:{...(current[id]??emptyReplyDraft),...change}}));
 }
 async function sendReply(content:ReplyContent){
   if(!thread||!canCompose||content.type!=="text"&&!mediaEnabled)return;
   const id=String(thread.id);
   if(selection.current.id!==id||sending.current.has(id))return;
   const authorized=captureAccess(id),target=selection.current;
   const path=`wecom/inbox/conversations/${id}`;
   sending.current.add(id);
   updateDraft(id,{sending:true,notice:undefined});
   try{
     let request=requests.current.get(id);
     if(!request||!await sameReply(request.content,content)){
       request={content,requestId:newRequestId()};
     }
     if(!authorized()||target!==selection.current)return;
     requests.current.set(id,request);
     const {requestId}=request;
     let result:RecordRow;
     if(content.type==="text"){
       result=await jsonPost<RecordRow>(path+"/reply",{content:content.text,requestId});
     }else{
       const body=new FormData();
       body.append("requestId",requestId);
       body.append("type",content.type);
       body.append("file",content.file);
       result=await api<RecordRow>(path+"/reply-media",{method:"POST",body});
     }
     if(!authorized())return;
     requests.current.delete(id);
     const status=String(result.delivery_status);
     const recorded=rememberReply(id,result);
     if(recorded&&content.type!=="text"){
       const files=mediaReceipts.current;
       files.set(String(result.id),{threadId:id,file:content.file});
       if(files.size>8)files.delete(files.keys().next().value!);
     }
     updateDraft(id,{
       ...(status==="FAILED"?{}:content.type==="text"?{text:""}:{file:null}),
       notice:status==="UNKNOWN"||status==="SENDING"
         ?{error:true,message:"发送结果未知或仍在处理中，请刷新核对，勿重复发送。"}
         :status==="FAILED"?{error:true,message:"发送失败，请核对收件人、配置与内容。"}
         :recorded?undefined:{message:deliveryLabel[status]||"发送请求已记录，请刷新会话核对投递结果。"},
     });
     void loadHistory(id);
   }catch(e){
     if(authorized()){
       if(accessLost(e)){forgetThread(id,e);setError((e as Error).message);}
       else updateDraft(id,{notice:{error:true,message:(e as Error).message}});
     }
   }finally{
     if(authorized()){sending.current.delete(id);updateDraft(id,{sending:false});}
   }
 }
 async function tick(){const result=await action.run(()=>api<RecordRow>("ops/tick",{method:"POST"}),"已执行催办、回访、SLA 与通知调度");if(result)outbox.reload();}
 // 发送失败、或因成员未绑定/未与机器人建单聊而停发的通知，是终态；不显式重新入队就会一直停在 NOT_CONFIGURED。
 async function retryNotification(id:string){const result=await action.run(()=>jsonPost<RecordRow>(`notifications/${id}/retry`,{}),"已重新入队，等待机器人或应用通道投递");if(result)await outbox.reload();}
 const latestInbound=messages.filter(x=>x.direction==="INBOUND"&&x.delivery_status!=="REDACTED").at(-1);
 async function startTicket(source=latestInbound){
   if(!thread||!threadReady||!source||source.source_ticket_id!=null||ticketSubmitting.current)return;
   action.reset();const request=++templateRequest.current;
   setTicketConversation(String(thread.id));setTicket({title:("企业微信协助请求 · "+(source.sender_userid||memberName(thread))).slice(0,240),description:String(source.content||"请核实消息并联系成员").slice(0,3000),assigneeId:"",priority:"NORMAL",deadline:dateInputFuture(24),sourceMessageId:source.id});
   setTemplateKey("");setFieldValues({});setTicketUploading(false);setTemplates([]);setPackages([]);setTemplateError("");setTemplateBusy(true);setCreateTicket(true);
   try{const [t,p]=await Promise.all([api<TicketTemplate[]>("ticket-templates"),api<RecordRow[]>("content-packages")]);if(request===templateRequest.current){setTemplates(t);setPackages(p.filter(x=>x.review_status==="APPROVED"));}}
   catch(e){if(request===templateRequest.current)setTemplateError((e as Error).message);}
   finally{if(request===templateRequest.current)setTemplateBusy(false);}
 }
 function closeTicket(){if(ticketSubmitting.current)return;++templateRequest.current;setCreateTicket(false);setTicketUploading(false);setFieldValues({});}
 async function saveTicket(e:FormEvent){
   e.preventDefault();if(action.busy||ticketSubmitting.current||templateBusy||ticketUploading||!ticketConversation||ticket.sourceMessageId==null||(templateKey&&!template))return;
   ticketSubmitting.current=true;
   const authorized=captureAccess(ticketConversation);
   try{
     const body={title:ticket.title,description:ticket.description,assigneeId:Number(ticket.assigneeId),
       deadline:new Date(ticket.deadline).toISOString(),priority:ticket.priority,sourceMessageId:ticket.sourceMessageId,
       ...(template?{templateKey:template.key,templateVersion:template.version,fieldValues}:{})};
     const result=await action.run(async()=>{
       try{return await jsonPost<RecordRow>(`wecom/inbox/conversations/${ticketConversation}/tickets`,body);}
       catch(error){
         if(accessLost(error)&&authorized())forgetThread(ticketConversation,error);
         throw error;
       }
     },"工单已创建");
     if(result&&authorized()){
       ++templateRequest.current;setCreateTicket(false);
       if(selection.current.id===ticketConversation){
         setMessages(rows=>rows.map(row=>String(row.id)===String(ticket.sourceMessageId)?{
           ...row, ...(bot?{source_ticket_id:result.id}:{}),
           linked_tickets:[...(Array.isArray(row.linked_tickets)?row.linked_tickets:[]).filter(t=>String(t.id)!==String(result.id)),result],
         }:row));
         void loadHistory(ticketConversation);
         void loadRelated(ticketConversation,selection.current.version);
       }
     }
   }finally{ticketSubmitting.current=false;}
 }
 const unread=threads.filter(t=>Number(t.unread_count)>0).length;
 const shown=unreadOnly?threads.filter(t=>Number(t.unread_count)>0||String(t.id)===selection.current.id):threads;
 return <div className={`message-workbench ${tab==="inbox"?"chat-workspace":""} ${tab==="inbox"&&mobileThread&&thread?"mobile-thread-active":""}`}>
 <header className="page-heading message-page-heading"><h1>企微内部消息</h1>
   <div className="message-page-actions">
     <Link href="/admin/kf" className="btn"><Headphones size={15}/>微信客服 <ArrowUpRight size={13}/></Link>
     <button type="button" className="btn" onClick={refresh} disabled={tab==="inbox"?loading:outbox.loading}><RefreshCcw size={15} className={(tab==="inbox"?loading:outbox.loading)?"spin":""}/>刷新</button>
   </div>
 </header>
 <div className="message-navigation">
   <div className="workbench-tabs" role="group" aria-label="消息渠道">
     <button type="button" aria-pressed={tab==="inbox"} className={tab==="inbox"?"active":""} onClick={()=>setTab("inbox")}><MessageCircle size={17}/> 会话收件箱</button>
     <button type="button" aria-pressed={tab==="outbox"} className={tab==="outbox"?"active":""} onClick={()=>setTab("outbox")}><Send size={16}/> 任务通知 / 催办记录</button>
   </div>
   <details className="message-channel-status"><summary><ShieldCheck size={15}/>渠道状态<ChevronDown size={13}/></summary>
     <div className="channel-states">
       <span className={`channel-state ${config?.bot_configured?"configured":""}`}><i/>机器人：{config?(config.bot_configured?"配置齐备":config.bot_enabled?"配置不完整":"未启用"):"未知"}</span>
       <span className={`channel-state ${config?.callback_configured?"configured":""}`}><i/>应用回调：{config?config.callback_configured?"已配置 · 待验收":"未配置":"未知"}</span>
       <span className={`channel-state ${config?.outbound_enabled?"configured":""}`}><i/>应用出站：{config?config.outbound_enabled?"已开启 · 待验收":"关闭":"未知"}</span>
     </div>
   </details>
 </div>
 <Feedback error={error||action.error||(tab==="outbox"?outbox.error:"")} message={action.message||broadcastResult}/>
 <PageFrame kind="workbench" label={tab==="inbox"?"企业微信会话":"任务通知记录"}>{tab==="inbox"?<div className={`inbox-grid inbox-redesign ${mobileThread&&thread?"is-thread-open":""}`}>
 <section className="inbox-list" aria-label="会话列表">
  <div className="inbox-list-head"><div className="between"><h2>会话列表 <span className="count-label">{threads.length}</span></h2><button type="button" className={`unread-toggle ${unreadOnly?"active":""}`} aria-pressed={unreadOnly} onClick={()=>setUnreadOnly(v=>!v)}>仅未读</button></div>
  <form className="inbox-search" onSubmit={e=>{e.preventDefault();void loadInbox();}}>
    <Search size={16}/><input ref={searchBox} aria-label="搜索企业微信成员" value={q} onChange={e=>setQ(e.target.value)} placeholder="姓名 / UserID / 群聊 ID"/>
    {q&&<button type="button" className="clear-search" aria-label="清空搜索" onClick={()=>{setQ("");void loadInbox(channel,"");searchBox.current?.focus();}}><X size={15}/></button>}
    <button className="btn btn-sm" type="submit" disabled={loading}>搜索</button>
  </form>
  <div className="inbox-list-summary"><select aria-label="筛选消息渠道" value={channel} onChange={e=>changeChannel(e.target.value)}><option value="">全部渠道</option><option value="WECOM_APP">自建应用</option><option value="WECOM_BOT">智能机器人</option></select><span>{unread} 个未读会话</span></div></div>
  <div className="inbox-list-scroll">{loading&&<p className="inbox-list-note" role="status">正在查询会话…</p>}
  {!loading&&shown.length===0&&<Empty message={error?"读取失败，请刷新重试":unreadOnly?"当前没有未读会话":"当前没有会话"}/>}
  {shown.map(t=><button type="button" disabled={loading} className={`inbox-item ${thread&&String(thread.id)===String(t.id)?"active":""}`} aria-pressed={Boolean(thread&&String(thread.id)===String(t.id))} key={String(t.id)} onClick={e=>{previousItem.current=e.currentTarget;void openThread(t);}}><span className="inbox-avatar">{initial(t)}</span><span className="inbox-meta"><span className="inbox-item-heading"><strong>{memberName(t)}</strong><small>{formatDate(t.last_message_at)}</small></span><span className="inbox-item-preview"><small>{(drafts[String(t.id)]?.text.trim()||drafts[String(t.id)]?.file)&&<span className="draft-marker">草稿</span>}{String(t.last_message||"（仅事件）").slice(0,60)}</small>{Number(t.unread_count)>0&&<span className="inbox-unread">{Number(t.unread_count)}</span>}</span><small className="inbox-group">{channelLabel(t)}{t.group_name?` · ${t.group_name}`:""}</small></span></button>)}</div>
 </section>
 <section className="inbox-conversation" aria-label="会话内容">{!thread?<div className="inbox-placeholder"><span className="empty-illustration"><MessageCircle size={32}/></span><b>选择一个会话</b><p>从左侧列表打开成员或群聊消息。</p></div>:<>
 <header className="inbox-convo-header">
   <div className="inbox-member-heading"><button type="button" className="icon-btn inbox-back" ref={backButton} onClick={()=>{setMobileThread(false);requestAnimationFrame(()=>previousItem.current?.focus({preventScroll:true}));}} aria-label="返回会话列表"><ArrowLeft size={20}/></button><span className="inbox-avatar">{initial(thread)}</span><div><b>{memberName(thread)}</b><div className="muted small">{channelLabel(thread)}{thread.group_name?` · ${thread.group_name}`:""}</div></div></div>
   <div className="inbox-header-actions">
     {latestInbound?.source_ticket_id!=null?<Link className="btn btn-sm" href={`/admin/tasks?task=${latestInbound.source_ticket_id}`}>查看关联工单</Link>:<button type="button" className="btn btn-sm" onClick={()=>void startTicket()} disabled={!threadReady||!latestInbound}><ClipboardPlus size={15}/> 从消息建单</button>}
     <button type="button" className="icon-btn" onClick={()=>openThread(thread,false)} disabled={threadLoading} aria-label="刷新当前会话" title="刷新当前会话"><RefreshCcw size={16} className={threadLoading?"spin":""}/></button>
     <button type="button" className="icon-btn" onClick={()=>setDetailsOpen(true)} aria-label="会话详情" aria-haspopup="dialog" title="会话详情"><Info size={18}/></button>
   </div>
 </header>
 <div className="history-pane"><div className="inbox-stream" ref={stream} tabIndex={0} aria-label="消息记录" onScroll={e=>{
   const pane=e.currentTarget;followLatest.current=pane.scrollHeight-pane.scrollTop-pane.clientHeight<48;
   setShowLatest(!followLatest.current);
 }}>{threadReady&&messages.length>0&&<div className="inbox-timeline-caption">最近 {messages.length} 条消息记录</div>}{messages.map(m=><ChatMessage key={String(m.id)} message={m} thread={thread} mediaEnabled={mediaEnabled} localFile={mediaReceipts.current.get(String(m.id))?.file} onTicket={()=>void startTicket(m)}/>)}
 {!threadReady?<p className="inbox-list-note" role="status">{threadLoading?"正在读取会话记录…":"会话记录读取失败，请刷新重试"}</p>:messages.length===0&&<Empty message="当前会话暂无消息记录"/>}</div>
 {showLatest&&<button type="button" className="jump-latest" onClick={()=>{
   const pane=stream.current;
   if(pane){followLatest.current=true;pane.scrollTop=pane.scrollHeight;setShowLatest(false);pane.focus({preventScroll:true});}
 }}><ChevronDown size={16}/>回到最新消息</button>}</div>
 <ConversationComposer key={String(thread.id)} draft={drafts[String(thread.id)]??emptyReplyDraft} canCompose={canCompose} mediaEnabled={mediaEnabled}
   unavailableReason={composeHint} bot={bot} group={group}
   onEdit={change=>updateDraft(String(thread.id),{...change,notice:undefined})} onSend={sendReply}/>
 </>}
 </section>
 </div>:<><div className="table-toolbar notification-toolbar"><div><h2>任务通知记录</h2><p className="muted small">审核、催办与 SLA 调度记录</p></div><div className="inline-actions">{isAdmin&&<button type="button" className="btn btn-primary" disabled={!(config?.bot_enabled?config?.bot_configured:config?.outbound_enabled)} onClick={()=>{action.reset();setBroadcastResult("");setBroadcast(true);}}><Send size={14}/> 内部群发</button>}<button type="button" className="btn" onClick={tick} disabled={action.busy}><RefreshCcw size={14}/> 手动执行调度</button></div></div><div className="info-note" style={{marginBottom:16}}>SENT 表示企业微信接口接受了消息，不代表成员已接收或阅读；重试、失败及未配置都会在此记录。</div>{outbox.loading?<p className="muted" role="status">读取通知…</p>:<Table head={["记录 ID","类型","任务","接收人","发送状态","重试次数","平台消息 ID","时间"]} rows={outbox.rows.map(n=>[
 <span key="no" className="code">#{String(n.id)}</span>,display(n.event_type),<NoticeCardPreview key="task" notice={n}/>,String(n.recipient_name||"管理员工作台"),<span key="status"><Status value={n.state}/>{Boolean(n.last_error)&&<small className="muted">{String(n.last_error)}</small>}{!n.deleted_task_id&&["FAILED","NOT_CONFIGURED"].includes(String(n.state))&&<button type="button" className="btn btn-sm" disabled={action.busy} onClick={()=>void retryNotification(String(n.id))}>重试</button>}</span>,String(n.send_attempts),String(n.provider_msgid||"—"),<DateCell key="date" value={n.created_at}/>
 ])}/>}</>}</PageFrame>
 {detailsOpen&&thread&&tab==="inbox"&&<Modal title="会话详情" onClose={()=>setDetailsOpen(false)}>
   <div className="inbox-context message-details"><ConversationDetails thread={thread}/>
     <section className="context-card"><h2><ClipboardPlus size={17}/> 关联工单 <Link href="/admin/tasks" className="context-heading-link" aria-label="打开工单中心" title="打开工单中心"><ArrowUpRight size={15}/></Link></h2>
       {relatedBusy?<p role="status">正在读取关联工单…</p>:relatedError?<><Feedback error={relatedError}/><button type="button" className="btn btn-sm" onClick={()=>loadRelated(String(thread.id),selection.current.version)}>重试</button></>:related.length===0?<p>暂无通过当前会话消息创建的工单。</p>:<div className="related-ticket-list">{related.map(t=><Link className="related-ticket" key={String(t.id)} href={`/admin/tasks?task=${t.id}`}><div className="related-ticket-top"><span className="code">{String(t.task_no)}</span><Status value={t.status}/></div><b>{String(t.title)}</b><small>{String(t.assignee_name||"—")} · {formatDate(t.due_at)}</small></Link>)}<small className="muted">最多显示最近 50 条来源工单</small></div>}
     </section>
     <section className="context-card context-notice"><h2><ShieldCheck size={17}/> 渠道说明</h2><p>{group?"机器人收到的群消息按发言人显示，工作台回复发送至整个群聊。":bot?"工作台回复通过本次单聊使用的机器人发送。":"自建应用接收内部成员消息。外部客户服务请进入微信客服。"}{bot&&" 开启原件留存并成功下载后，可在消息下方取得附件。其他媒体仅显示类型。"}</p></section>
   </div>
 </Modal>}
 {broadcast&&<InternalBroadcast bot={Boolean(config?.bot_enabled)} onClose={()=>setBroadcast(false)} onQueued={count=>{setBroadcast(false);setBroadcastResult(`已确认 ${count} 位成员的发送队列记录，实际状态请查通知记录。`);void outbox.reload();}}/>}
 {createTicket&&<Modal title={bot?"从机器人消息创建工单":"从企业微信应用消息创建工单"} onClose={closeTicket}><form onSubmit={saveTicket}><p className="muted small">来源消息 #{String(ticket.sourceMessageId)}</p><Field label="标题"><input required maxLength={240} value={ticket.title} onChange={e=>setTicket(v=>({...v,title:e.target.value}))}/></Field><Field label="工单说明"><textarea required maxLength={3000} value={ticket.description} onChange={e=>setTicket(v=>({...v,description:e.target.value}))}/></Field><div className="form-grid"><Field label="执行人员"><select required value={ticket.assigneeId} onChange={e=>setTicket(v=>({...v,assigneeId:e.target.value}))}><option value="">选择客服 / 官方助理</option>{people.filter(p=>["support","assistant"].includes(String(p.person_type))).map(p=><option value={String(p.id)} key={String(p.id)}>{String(p.name)}</option>)}</select></Field><Field label="优先级"><select value={ticket.priority} onChange={e=>setTicket(v=>({...v,priority:e.target.value}))}><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select></Field><Field label="业务截止时间"><input required type="datetime-local" value={ticket.deadline} onChange={e=>setTicket(v=>({...v,deadline:e.target.value}))}/></Field></div><Field label="工单模板"><select disabled={templateBusy||action.busy} value={templateKey} onChange={e=>{setTemplateKey(e.target.value);setFieldValues({});setTicketUploading(false);}}><option value="">普通工单（不使用模板）</option>{templates.map(t=><option key={t.key} value={t.key}>{t.title} · v{t.version}</option>)}</select></Field>{templateBusy&&<p className="muted small" role="status">正在加载模板与已审核素材…</p>}{templateError&&<Feedback error={"模板暂不可用，可创建普通工单："+templateError}/>} {template&&<TicketFields
   key={JSON.stringify([template.key,template.version])}
   fields={template.fields.filter(f=>f.phase==="DISPATCH")} values={fieldValues} onChange={setFieldValues}
   packages={packages} onUploadingChange={setTicketUploading}/>}<div className="info-note">建单时保留所选消息、模板版本及已审核素材快照；执行者仍通过鉴权 H5 回传。</div><Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={closeTicket} disabled={action.busy}>取消</button><SubmitButton busy={action.busy||templateBusy} disabled={ticketUploading}>创建工单</SubmitButton></div></form></Modal>}
 </div>;
}
