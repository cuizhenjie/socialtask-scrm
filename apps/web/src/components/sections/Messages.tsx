"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import {ArrowLeft,ArrowUpRight,RefreshCcw,Send,MessageCircle,ClipboardPlus,Search,UserRound,UsersRound,ShieldCheck,Info,Headphones} from "lucide-react";
import {api,jsonPost,dateInputFuture,type RecordRow,formatDate,display} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {InternalBroadcast} from "./InternalBroadcast";
import {PageFrame} from "@/components/DesignSystem";
import {TicketFields,type TicketTemplate} from "@/components/TicketFields";
import {PageHeading,Feedback,Table,Status,DateCell,Modal,Field,SubmitButton,Empty} from "@/components/Ui";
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
function ChatMessage({message,thread,mediaEnabled,onTicket}:{message:RecordRow;thread:RecordRow;mediaEnabled:boolean;onTicket:()=>void}){
 const outgoing=message.direction==="OUTBOUND",redacted=message.delivery_status==="REDACTED";
 const sender=String(message.sender_userid||(isGroup(thread)?"群成员":memberName(thread)));
 const source=outgoing?(deliveryLabel[String(message.delivery_status)]||"发送记录"):thread.channel==="WECOM_BOT"?sender:"企业微信回调";
 return <div className={`chat-line ${outgoing?"outbound":"inbound"}`}>
   {!outgoing&&<span className="chat-avatar">{Array.from(sender)[0]||"?"}</span>}
   <div className="chat-message">
     <small className="chat-source">{source} · {String(message.message_type)}</small>
     <div className="chat-bubble"><p>{redacted?"（消息正文已按保留期清理）":String(message.content||"（无正文）")}</p>
       {!redacted&&thread.channel==="WECOM_BOT"&&Array.isArray(message.bot_media)&&message.bot_media.map(file=>
         <a key={String(file.slot)} className="btn btn-sm" href={`/api/proxy/wecom/inbox/messages/${message.id}/media?slot=${file.slot}`}>
           下载 {String(file.filename)} · {Math.ceil(Number(file.media_bytes)/1024)} KiB
         </a>)}
       {thread.channel!=="WECOM_BOT"&&Boolean(message.media_available)&&mediaEnabled&&<a className="btn btn-sm" href={`/api/proxy/wecom/inbox/messages/${message.id}/media`}>下载媒体原件</a>}
     </div>
     <small className="chat-time">{formatDate(message.message_at)}
       {message.source_ticket_id!=null&&<Link className="link-blue" href={`/admin/tasks?task=${message.source_ticket_id}`}> · 查看关联工单 #{String(message.source_ticket_id)}</Link>}
       {message.bot_task_id!=null&&message.bot_task_id!==message.source_ticket_id&&<Link className="link-blue" href={`/admin/tasks?task=${message.bot_task_id}`}> · 工单 #{String(message.bot_task_id)}</Link>}
       {!outgoing&&!redacted&&message.source_ticket_id==null&&<button type="button" className="link-blue" onClick={onTicket} aria-label={`从消息 #${message.id} 建单`}> · 以此消息建单</button>}
     </small>
   </div>
   {outgoing&&<span className="chat-avatar outbound-avatar">ST</span>}
 </div>;
}
function ConversationDetails({thread}:{thread:RecordRow|null}){
 const group=!!thread&&isGroup(thread);
 return <section className="context-card">
  <h2>{group?<UsersRound size={17}/>:<UserRound size={17}/>} {group?"群聊信息":"成员信息"}</h2>
  {thread?<><div className="context-member"><span className="inbox-avatar">{initial(thread)}</span>
    <div><b>{memberName(thread)}</b><span className={`context-binding ${thread.person_id?"bound":""}`}>{group?"群聊":thread.person_id?"已关联人员档案":"未关联人员"}</span></div>
  </div><dl className="context-details">
    <div><dt>会话渠道</dt><dd>{channelLabel(thread)}</dd></div>
    <div><dt>{group?"群聊 ChatID":"企业微信 UserID"}</dt><dd>{String(thread.peer_userid||"—")}</dd></div>
    {!group&&<><div><dt>所属分组</dt><dd>{String(thread.group_name||"—")}</dd></div><div><dt>人员档案</dt><dd>{thread.person_id?`#${thread.person_id}`:"未关联"}</dd></div></>}
    <div><dt>最近消息时间</dt><dd>{formatDate(thread.last_message_at)}</dd></div>
  </dl>{!group&&<Link href="/admin/people" className="btn context-link">企微组织架构 <ArrowUpRight size={14}/></Link>}</>:<Empty message="选择会话后查看详细信息"/>}
 </section>;
}
export default function Messages(){
 const[tab,setTab]=useState<"inbox"|"outbox">("inbox"),[q,setQ]=useState(""),[thread,setThread]=useState<RecordRow|null>(null),[messages,setMessages]=useState<RecordRow[]>([]),[threads,setThreads]=useState<RecordRow[]>([]);
 const[loading,setLoading]=useState(true),[error,setError]=useState(""),[reply,setReply]=useState(""),[config,setConfig]=useState<RecordRow|null>(null);
 const[unreadOnly,setUnreadOnly]=useState(false),[mobileThread,setMobileThread]=useState(false);
 const[people,setPeople]=useState<RecordRow[]>([]),[createTicket,setCreateTicket]=useState(false),[ticket,setTicket]=useState({title:"",description:"",assigneeId:"",priority:"NORMAL",deadline:"",sourceMessageId:null as unknown});
 const [broadcast,setBroadcast]=useState(false),[isAdmin,setIsAdmin]=useState(false),[broadcastResult,setBroadcastResult]=useState("");
 const outbox=useRows("notifications"),action=useAction();
 const selection=useRef({id:"",version:0}),listRequest=useRef(0),stream=useRef<HTMLDivElement>(null),backButton=useRef<HTMLButtonElement>(null),previousItem=useRef<HTMLButtonElement|null>(null);
 const[threadReady,setThreadReady]=useState(false),[threadLoading,setThreadLoading]=useState(false);
 const[related,setRelated]=useState<RecordRow[]>([]),[relatedBusy,setRelatedBusy]=useState(false),[relatedError,setRelatedError]=useState("");
 const relatedRequest=useRef(0),templateRequest=useRef(0),ticketSubmitting=useRef(false);
 const[ticketConversation,setTicketConversation]=useState("");
 const[templates,setTemplates]=useState<TicketTemplate[]>([]),[packages,setPackages]=useState<RecordRow[]>([]),[templateKey,setTemplateKey]=useState(""),[templateBusy,setTemplateBusy]=useState(false),[templateError,setTemplateError]=useState("");
 const[fieldValues,setFieldValues]=useState<Record<string,string|number|boolean>>({});
 const template=templates.find(t=>t.key===templateKey);
 const[mediaKind,setMediaKind]=useState("text"),[mediaFile,setMediaFile]=useState<File|null>(null);
 const sending=useRef(false),request=useRef<{fingerprint:string;id:string}|null>(null);
 const[channel,setChannel]=useState("");
 const bot=thread?.channel==="WECOM_BOT",group=Boolean(thread&&isGroup(thread));
 const canCompose=Boolean(threadReady&&(bot?config?.bot_configured&&thread?.current_bot&&(group||thread?.person_id):config?.outbound_enabled&&thread?.person_id));
 const mediaEnabled=Boolean(bot?config?.bot_configured:config?.media_enabled);
 const maxMediaMiB=["image","voice"].includes(mediaKind)?2:bot?4:5;
 const composeHint=bot
   ? !config?.bot_configured?"机器人通道尚未配置":!thread?.current_bot?"会话属于其他机器人":"请关联在用成员以回复单聊"
   : "仅已关联人员且开启应用出站时可回复";
 const replyBytes=new TextEncoder().encode(reply.trim()).length;
 async function loadRelated(id:string,version:number){
   const request=++relatedRequest.current;setRelatedBusy(true);setRelatedError("");
   const current=()=>selection.current.id===id&&selection.current.version===version&&relatedRequest.current===request;
   try{const rows=await api<RecordRow[]>(`wecom/inbox/conversations/${id}/tickets`);if(current())setRelated(rows);}
   catch(e){if(current())setRelatedError((e as Error).message);}
   finally{if(current())setRelatedBusy(false);}
 }
 async function loadInbox(filter=channel){
   const request=++listRequest.current;setLoading(true);setError("");
   try{
     const query=new URLSearchParams();
     if(q.trim())query.set("q",q.trim());
     if(filter)query.set("channel",filter);
     const rows=await api<RecordRow[]>("wecom/inbox/conversations?"+query);
     if(request!==listRequest.current)return;
     setThreads(rows);
     const nextConfig=await api<RecordRow>("wecom/config");
     if(request===listRequest.current){setConfig(nextConfig);return rows;}
   }catch(e){if(request===listRequest.current)setError((e as Error).message);}
   finally{if(request===listRequest.current)setLoading(false);}
 }
 useEffect(()=>{loadInbox();api<RecordRow>("me").then(user=>setIsAdmin(user.role==="admin")).catch(()=>{});api<RecordRow[]>("people/assignees").then(setPeople).catch(()=>{});},[]);
 async function openThread(row:RecordRow,reveal=true){
   const id=String(row.id),version=selection.current.version+1;
   if(selection.current.id!==id){setReply("");setMediaKind("text");setMediaFile(null);request.current=null;}
   selection.current={id,version};setThread(row);setThreadReady(false);setThreadLoading(true);setMessages([]);setError("");setRelated([]);
   void loadRelated(id,version);
   if(reveal)setMobileThread(true);
   const current=()=>selection.current.version===version;
   try{
     const rows=await api<RecordRow[]>(`wecom/inbox/conversations/${id}/messages`);
     if(!current())return;
     setMessages(rows.reverse());setThreadReady(true);
     await api(`wecom/inbox/conversations/${id}/read`,{method:"POST"});
     if(current()){setThreads(t=>t.map(x=>String(x.id)===id?{...x,unread_count:0}:x));setThread(t=>t&&String(t.id)===id?{...t,unread_count:0}:t);}
   }catch(e){if(current())setError((e as Error).message);}
   finally{if(current())setThreadLoading(false);}
 }
 useEffect(()=>{if(mobileThread&&window.matchMedia("(max-width: 620px)").matches)backButton.current?.focus({preventScroll:true});},[mobileThread]);
 useEffect(()=>{if(threadReady&&stream.current)stream.current.scrollTop=stream.current.scrollHeight;},[threadReady,messages,tab,mobileThread]);
 async function refresh(){if(tab==="inbox"){const version=selection.current.version;const rows=await loadInbox();if(thread&&selection.current.version===version)await openThread(rows?.find(row=>row.id===thread.id)||thread,false);}else await outbox.reload();}
 function changeChannel(value:string){
   setChannel(value);selection.current={id:"",version:selection.current.version+1};
   setThread(null);setMessages([]);setThreadReady(false);setMobileThread(false);setThreads([]);
   void loadInbox(value);
 }
 async function sendReply(e:FormEvent){
   e.preventDefault();if(!thread||!canCompose||action.busy||sending.current)return;
   const text=mediaKind==="text",file=mediaFile;
   if(text?(!reply.trim()||replyBytes>2048):(!mediaEnabled||!file||file.size>maxMediaMiB*1024*1024))return;
   const id=String(thread.id),version=selection.current.version;
   const fingerprint=JSON.stringify([id,mediaKind,text?reply.trim():file?.name,text?null:file?.size,text?null:file?.lastModified]);
   if(!request.current||request.current.fingerprint!==fingerprint){
     if(!globalThis.crypto?.randomUUID){setError("安全发送需要 HTTPS 或本机开发环境");return;}
     request.current={fingerprint,id:crypto.randomUUID()};
   }
   const requestId=request.current.id;sending.current=true;
   try{
     const result=await action.run(()=>{
       if(text)return jsonPost<RecordRow>("wecom/inbox/conversations/"+id+"/reply",{content:reply,requestId});
       const body=new FormData();body.append("requestId",requestId);body.append("type",mediaKind);body.append("file",file!);
       return api<RecordRow>("wecom/inbox/conversations/"+id+"/reply-media",{method:"POST",body});
     },bot?"已记录机器人发送请求，请刷新会话查看投递结果。":"发送请求状态已记录，请查看消息结果（平台接受不代表已读）");
     if(result&&selection.current.version===version){
       request.current=null;setReply("");setMediaFile(null);setMediaKind("text");
       await openThread(thread,false);
       if(result.delivery_status==="UNKNOWN"||result.delivery_status==="SENDING")setError("发送结果未知或正在处理，请刷新核对，勿重复发送。");
       else if(result.delivery_status==="FAILED")setError("发送失败，请核对收件人、配置与内容。");
     }
   }finally{sending.current=false;}
 }
 async function tick(){const result=await action.run(()=>api<RecordRow>("ops/tick",{method:"POST"}),"已执行催办、回访、SLA 与通知调度");if(result)outbox.reload();}
 // 发送失败、或因成员未绑定/未与机器人建单聊而停发的通知，是终态；不显式重新入队就会一直停在 NOT_CONFIGURED。
 async function retryNotification(id:string){const result=await action.run(()=>jsonPost<RecordRow>(`notifications/${id}/retry`,{}),"已重新入队，等待机器人或应用通道投递");if(result)await outbox.reload();}
 const latestInbound=messages.filter(x=>x.direction==="INBOUND"&&x.delivery_status!=="REDACTED").at(-1);
 async function startTicket(source=latestInbound){
   if(!thread||!threadReady||!source||source.source_ticket_id!=null||ticketSubmitting.current)return;
   action.reset();const request=++templateRequest.current;
   setTicketConversation(String(thread.id));setTicket({title:("企业微信协助请求 · "+(source.sender_userid||memberName(thread))).slice(0,240),description:String(source.content||"请核实消息并联系成员").slice(0,3000),assigneeId:"",priority:"NORMAL",deadline:dateInputFuture(24),sourceMessageId:source.id});
   setTemplateKey("");setFieldValues({});setTemplates([]);setPackages([]);setTemplateError("");setTemplateBusy(true);setCreateTicket(true);
   try{const [t,p]=await Promise.all([api<TicketTemplate[]>("ticket-templates"),api<RecordRow[]>("content-packages")]);if(request===templateRequest.current){setTemplates(t);setPackages(p.filter(x=>x.review_status==="APPROVED"));}}
   catch(e){if(request===templateRequest.current)setTemplateError((e as Error).message);}
   finally{if(request===templateRequest.current)setTemplateBusy(false);}
 }
 function closeTicket(){if(ticketSubmitting.current)return;++templateRequest.current;setCreateTicket(false);}
 async function saveTicket(e:FormEvent){
   e.preventDefault();if(action.busy||ticketSubmitting.current||templateBusy||!ticketConversation||ticket.sourceMessageId==null||(templateKey&&!template))return;
   ticketSubmitting.current=true;
   try{
     const result=await action.run(()=>jsonPost<RecordRow>(`wecom/inbox/conversations/${ticketConversation}/tickets`,{title:ticket.title,description:ticket.description,assigneeId:Number(ticket.assigneeId),deadline:new Date(ticket.deadline).toISOString(),priority:ticket.priority,sourceMessageId:ticket.sourceMessageId,...(template?{templateKey:template.key,templateVersion:template.version,fieldValues}:{})}),"工单已创建");
     if(result){
       ++templateRequest.current;setCreateTicket(false);
       if(selection.current.id===ticketConversation){
         if(bot)setMessages(rows=>rows.map(row=>row.id===ticket.sourceMessageId?{...row,source_ticket_id:result.id}:row));
         void loadRelated(ticketConversation,selection.current.version);
       }
     }
   }finally{ticketSubmitting.current=false;}
 }
 const unread=threads.filter(t=>Number(t.unread_count)>0).length;
 const shown=unreadOnly?threads.filter(t=>Number(t.unread_count)>0||String(t.id)===selection.current.id):threads;
 return <div className={`message-workbench ${tab==="inbox"&&mobileThread&&thread?"mobile-thread-active":""}`}><PageHeading eyebrow="WECOM / MESSAGE HUB" title="企微内部消息" description="处理企业微信应用消息和机器人单聊、群聊，可从收到的消息跟进工单。" actions={<button type="button" className="btn" onClick={refresh} disabled={tab==="inbox"?loading:outbox.loading}><RefreshCcw size={15} className={(tab==="inbox"?loading:outbox.loading)?"spin":""}/> 刷新</button>}/>
 <div className="channel-strip"><div className="channel-summary"><ShieldCheck size={18}/><div><b>企业微信</b><small>应用消息与智能机器人</small></div></div><div className="channel-states"><span className={`channel-state ${config?.callback_configured?"configured":""}`}><i/>应用回调：{config?config.callback_configured?"已配置 · 待验收":"未配置":"未知"}</span><span className={`channel-state ${config?.outbound_enabled?"configured":""}`}><i/>应用出站：{config?config.outbound_enabled?"已开启 · 待验收":"关闭":"未知"}</span><span className={`channel-state ${config?.bot_configured?"configured":""}`}><i/>机器人：{config?(config.bot_configured?"配置齐备":config.bot_enabled?"配置不完整":"未启用"):"未知"}</span><Link href="/admin/kf" className="channel-state channel-entry"><Headphones size={14}/> 微信客服 <ArrowUpRight size={12}/></Link></div></div>
 <div className="workbench-tabs" role="group" aria-label="消息渠道"><button type="button" aria-pressed={tab==="inbox"} className={tab==="inbox"?"active":""} onClick={()=>setTab("inbox")}><MessageCircle size={17}/> 会话收件箱</button><button type="button" aria-pressed={tab==="outbox"} className={tab==="outbox"?"active":""} onClick={()=>setTab("outbox")}><Send size={16}/> 任务通知 / 催办记录</button></div>
 <Feedback error={error||action.error||(tab==="outbox"?outbox.error:"")} message={action.message||broadcastResult}/>
 <PageFrame kind="workbench" label={tab==="inbox"?"企业微信会话":"任务通知记录"}>{tab==="inbox"?<div className={`inbox-grid inbox-redesign ${mobileThread&&thread?"is-thread-open":""}`}>
 <section className="inbox-list" aria-label="会话列表">
  <div className="inbox-list-head"><div className="between"><h2>会话列表 <span className="count-label">{threads.length}</span></h2><button type="button" className={`unread-toggle ${unreadOnly?"active":""}`} aria-pressed={unreadOnly} onClick={()=>setUnreadOnly(v=>!v)}>仅未读</button></div>
  <form className="inbox-search" onSubmit={e=>{e.preventDefault();loadInbox();}}><Search size={16}/><input aria-label="搜索企业微信成员" value={q} onChange={e=>setQ(e.target.value)} placeholder="姓名 / UserID / 群聊 ID"/><button className="btn btn-sm" type="submit" disabled={loading}>搜索</button></form>
  <div className="inbox-list-summary"><select aria-label="筛选消息渠道" value={channel} onChange={e=>changeChannel(e.target.value)}><option value="">全部渠道</option><option value="WECOM_APP">自建应用</option><option value="WECOM_BOT">智能机器人</option></select><span>{unread} 个未读会话</span></div></div>
  <div className="inbox-list-scroll">{loading&&<p className="inbox-list-note" role="status">正在查询会话…</p>}
  {!loading&&shown.length===0&&<Empty message={error?"读取失败，请刷新重试":unreadOnly?"当前没有未读会话":"当前没有会话"}/>}
  {shown.map(t=><button type="button" className={`inbox-item ${thread&&String(thread.id)===String(t.id)?"active":""}`} aria-pressed={Boolean(thread&&String(thread.id)===String(t.id))} key={String(t.id)} onClick={e=>{previousItem.current=e.currentTarget;void openThread(t);}}><span className="inbox-avatar">{initial(t)}</span><span className="inbox-meta"><span className="inbox-item-heading"><strong>{memberName(t)}</strong><small>{formatDate(t.last_message_at)}</small></span><span className="inbox-item-preview"><small>{String(t.last_message||"（仅事件）").slice(0,60)}</small>{Number(t.unread_count)>0&&<span className="inbox-unread">{Number(t.unread_count)}</span>}</span><small className="inbox-group">{channelLabel(t)}{t.group_name?` · ${t.group_name}`:""}</small></span></button>)}</div>
 </section>
 <section className="inbox-conversation" aria-label="会话内容">{!thread?<div className="inbox-placeholder"><span className="empty-illustration"><MessageCircle size={32}/></span><b>选择一个成员会话</b><p>查看消息、回复会话或从消息创建工单。</p></div>:<>
 <header className="inbox-convo-header"><div className="inbox-member-heading"><button type="button" className="icon-btn inbox-back" ref={backButton} onClick={()=>{setMobileThread(false);requestAnimationFrame(()=>previousItem.current?.focus({preventScroll:true}));}} aria-label="返回会话列表"><ArrowLeft size={20}/></button><span className="inbox-avatar">{initial(thread)}</span><div><b>{memberName(thread)}</b><div className="muted small">{channelLabel(thread)}{thread.group_name?` · ${thread.group_name}`:""}</div></div></div><div className="inbox-header-actions">{latestInbound?.source_ticket_id!=null?<Link className="btn btn-sm" href={`/admin/tasks?task=${latestInbound.source_ticket_id}`}>查看关联工单</Link>:<button type="button" className="btn btn-sm" onClick={()=>void startTicket()} disabled={!threadReady||!latestInbound}><ClipboardPlus size={15}/> 从消息建单</button>}<button type="button" className="icon-btn" onClick={()=>openThread(thread,false)} disabled={threadLoading} aria-label="刷新当前会话" title="刷新当前会话"><RefreshCcw size={16} className={threadLoading?"spin":""}/></button></div></header>
 <div className="inbox-stream" ref={stream} tabIndex={0} aria-label="消息记录">{threadReady&&messages.length>0&&<div className="inbox-timeline-caption">最近 {messages.length} 条消息记录</div>}{messages.map(m=><ChatMessage key={String(m.id)} message={m} thread={thread} mediaEnabled={mediaEnabled} onTicket={()=>void startTicket(m)}/>)}
 {!threadReady?<Empty message={threadLoading?"正在读取会话…":"会话读取失败，请刷新重试"}/>:messages.length===0&&<Empty message="当前会话暂无消息记录"/>}</div>
 <form className="inbox-reply" onSubmit={sendReply}><div className="reply-heading"><b>{group?"回复当前群聊":bot?"回复机器人单聊":"回复应用消息"}</b><span className="muted small">{mediaKind==="text"?replyBytes+"/2048 B":`附件上限 ${maxMediaMiB} MiB`}</span></div>{mediaEnabled&&<select className="filter-select" aria-label="消息类型" value={mediaKind} disabled={!canCompose||action.busy} onChange={e=>{setMediaKind(e.target.value);setMediaFile(null);request.current=null;}}><option value="text">文本</option><option value="image">图片</option><option value="voice">语音 (AMR)</option><option value="video">视频 (MP4)</option><option value="file">文件</option></select>}{mediaKind==="text"?<textarea aria-label="回复内容" maxLength={1000} disabled={!canCompose||action.busy} required value={reply} onChange={e=>setReply(e.target.value)} placeholder={canCompose?(group?"输入发送至当前群聊的内容…":"输入消息内容…"):composeHint}/>:<input aria-label="选择媒体" type="file" required key={mediaKind} disabled={!canCompose||action.busy} accept={mediaKind==="image"?"image/png,image/jpeg":mediaKind==="voice"?".amr":mediaKind==="video"?".mp4":undefined} onChange={e=>{setMediaFile(e.target.files?.[0]||null);request.current=null;}}/>}<div className="reply-actions"><span className="muted small"><Info size={13}/> 接口接受不代表已读</span><button className="btn btn-primary" type="submit" disabled={!canCompose||action.busy||(mediaKind==="text"?(!reply.trim()||replyBytes>2048):(!mediaFile||mediaFile.size>maxMediaMiB*1024*1024))}><Send size={15}/> {group?"发送至群聊":bot?"发送机器人消息":"发送应用消息"}</button></div></form></>}
 </section>
 <aside className="inbox-context" aria-label="会话及工单操作"><ConversationDetails thread={thread}/>
 <section className="context-card"><h2><ClipboardPlus size={17}/> 关联工单 <Link href="/admin/tasks" className="context-heading-link" aria-label="打开工单中心" title="打开工单中心"><ArrowUpRight size={15}/></Link></h2>{!thread?<p>选择会话后查看来源工单。</p>:relatedBusy?<p role="status">正在读取关联工单…</p>:relatedError?<><Feedback error={relatedError}/><button type="button" className="btn btn-sm" onClick={()=>loadRelated(String(thread.id),selection.current.version)}>重试</button></>:related.length===0?<p>暂无通过当前会话消息创建的工单。</p>:<div className="related-ticket-list">{related.map(t=><Link className="related-ticket" key={String(t.id)} href={`/admin/tasks?task=${t.id}`}><div className="related-ticket-top"><span className="code">{String(t.task_no)}</span><Status value={t.status}/></div><b>{String(t.title)}</b><small>{String(t.assignee_name||"—")} · {formatDate(t.due_at)}</small></Link>)}<small className="muted">最多显示最近 50 条来源工单</small></div>}</section>
 <section className="context-card context-notice"><h2><ShieldCheck size={17}/> 渠道说明</h2><p>{group?"机器人收到的群消息按发言人显示，工作台回复发送至整个群聊。":bot?"工作台回复通过本次单聊使用的机器人发送。":"自建应用接收内部成员消息。外部客户服务请进入微信客服。"}{bot&&" 开启原件留存并成功下载后，可在消息下方取得附件。其他媒体仅显示类型。"}</p></section></aside>
 </div>:<><div className="table-toolbar notification-toolbar"><div><h2>任务通知记录</h2><p className="muted small">审核、催办与 SLA 调度记录</p></div><div className="inline-actions">{isAdmin&&<button type="button" className="btn btn-primary" disabled={!(config?.bot_enabled?config?.bot_configured:config?.outbound_enabled)} onClick={()=>{action.reset();setBroadcastResult("");setBroadcast(true);}}><Send size={14}/> 内部群发</button>}<button type="button" className="btn" onClick={tick} disabled={action.busy}><RefreshCcw size={14}/> 手动执行调度</button></div></div><div className="info-note" style={{marginBottom:16}}>SENT 表示企业微信接口接受了消息，不代表成员已接收或阅读；重试、失败及未配置都会在此记录。</div>{outbox.loading?<p className="muted" role="status">读取通知…</p>:<Table head={["记录 ID","类型","任务","接收人","发送状态","重试次数","平台消息 ID","时间"]} rows={outbox.rows.map(n=>[
 <span key="no" className="code">#{String(n.id)}</span>,display(n.event_type),n.task_id?<Link key="task" href={`/admin/tasks?task=${n.task_id}`} className="link-blue">#{String(n.task_id)}</Link>:"—",String(n.recipient_name||"管理员工作台"),<span key="status"><Status value={n.state}/>{Boolean(n.last_error)&&<small className="muted">{String(n.last_error)}</small>}{!n.deleted_task_id&&["FAILED","NOT_CONFIGURED"].includes(String(n.state))&&<button type="button" className="btn btn-sm" disabled={action.busy} onClick={()=>void retryNotification(String(n.id))}>重试</button>}</span>,String(n.send_attempts),String(n.provider_msgid||"—"),<DateCell key="date" value={n.created_at}/>
 ])}/>}</>}</PageFrame>
 {broadcast&&<InternalBroadcast bot={Boolean(config?.bot_enabled)} onClose={()=>setBroadcast(false)} onQueued={count=>{setBroadcast(false);setBroadcastResult(`已确认 ${count} 位成员的发送队列记录，实际状态请查通知记录。`);void outbox.reload();}}/>}
 {createTicket&&<Modal title={bot?"从机器人消息创建工单":"从企业微信应用消息创建工单"} onClose={closeTicket}><form onSubmit={saveTicket}><p className="muted small">来源消息 #{String(ticket.sourceMessageId)}</p><Field label="标题"><input required maxLength={240} value={ticket.title} onChange={e=>setTicket(v=>({...v,title:e.target.value}))}/></Field><Field label="工单说明"><textarea required maxLength={3000} value={ticket.description} onChange={e=>setTicket(v=>({...v,description:e.target.value}))}/></Field><div className="form-grid"><Field label="执行人员"><select required value={ticket.assigneeId} onChange={e=>setTicket(v=>({...v,assigneeId:e.target.value}))}><option value="">选择客服 / 官方助理</option>{people.filter(p=>["support","assistant"].includes(String(p.person_type))).map(p=><option value={String(p.id)} key={String(p.id)}>{String(p.name)}</option>)}</select></Field><Field label="优先级"><select value={ticket.priority} onChange={e=>setTicket(v=>({...v,priority:e.target.value}))}><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select></Field><Field label="业务截止时间"><input required type="datetime-local" value={ticket.deadline} onChange={e=>setTicket(v=>({...v,deadline:e.target.value}))}/></Field></div><Field label="工单模板"><select disabled={templateBusy||action.busy} value={templateKey} onChange={e=>{setTemplateKey(e.target.value);setFieldValues({});}}><option value="">普通工单（不使用模板）</option>{templates.map(t=><option key={t.key} value={t.key}>{t.title} · v{t.version}</option>)}</select></Field>{templateBusy&&<p className="muted small" role="status">正在加载模板与已审核素材…</p>}{templateError&&<Feedback error={"模板暂不可用，可创建普通工单："+templateError}/>} {template&&<TicketFields fields={template.fields.filter(f=>f.phase==="DISPATCH")} values={fieldValues} onChange={setFieldValues} packages={packages}/>}<div className="info-note">建单时保留所选消息、模板版本及已审核素材快照；执行者仍通过鉴权 H5 回传。</div><Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={closeTicket} disabled={action.busy}>取消</button><SubmitButton busy={action.busy||templateBusy}>创建工单</SubmitButton></div></form></Modal>}
 </div>;
}
