"use client";

import {useEffect,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import {ArrowLeft,ClipboardList,MessageCircle,RefreshCcw,Send,ShieldCheck,UserRound} from "lucide-react";
import {api,ApiError,formatDate,jsonPost,type RecordRow} from "@/lib/api";
import {requestId} from "@/lib/request-id";
import styles from "./KfInbox.module.css";
import {KfCustomerLink} from "./KfCustomerLink";
import {PageFrame} from "@/components/DesignSystem";
import {Empty,Feedback,Field,PageHeading,Status,SubmitButton} from "@/components/Ui";

type Channel = {configured:boolean;retention_days:number;last_sync_at?:string;has_more:boolean};
const delivery:Record<string,string> = {
  SENDING:"正在提交", ACCEPTED:"平台已受理", RECEIVED:"已送达客户", FAILED:"发送失败", UNKNOWN:"结果待核实",
};
const originLabel=(origin:unknown)=>Number(origin)===3?"微信客户":Number(origin)===5?"接待人员":"客服事件";
const firstChar=(text:string)=>Array.from(text.trim())[0]??"?";

export default function KfInbox() {
  const [channel,setChannel]=useState<Channel|null>(null);
  const [rows,setRows]=useState<RecordRow[]>([]), [messages,setMessages]=useState<RecordRow[]>([]);
  const [peer,setPeer]=useState(""), [drafts,setDrafts]=useState<Record<string,string>>({});
  const [loading,setLoading]=useState(true), [reading,setReading]=useState(false);
  const [syncing,setSyncing]=useState(false), [sending,setSending]=useState(false);
  const [error,setError]=useState(""), [info,setInfo]=useState("");
  const [filter,setFilter]=useState(""), [page,setPage]=useState(1), [older,setOlder]=useState(false);
  const [ready,setReady]=useState(false);
  const [,tick]=useState(0);
  const listPageSize=40, messagePageSize=50;
  const listVersion=useRef(0), messageVersion=useRef(0), sendLock=useRef(false), syncLock=useRef(false);
  const selected=useRef(""), listPage=useRef(1);
  const receipts=useRef(new Map<string,{content:string;key:string}>());
  const stream=useRef<HTMLDivElement>(null), previousItem=useRef<HTMLButtonElement|null>(null);
  const backButton=useRef<HTMLButtonElement>(null);
  const anchor=useRef<number|null>(null);
  const current=rows.find(r=>r.peer_key===peer);
  const customerId=current&&current.customer_id!=null?Number(current.customer_id):null;
  const customerName=String(current?.customer_name??"");
  const displayName=customerName||"客服客户 #"+peer.slice(0,10);
  const draft=drafts[peer]??"";
  const bytes=new TextEncoder().encode(draft.trim()).length;
  const deadline=Date.parse(String(current?.last_customer_message_at))+48*3600_000;
  const windowMs=deadline-Date.now();
  const inWindow=windowMs>0;
  const windowText=!current?.last_customer_message_at?"等待客户来信":!inWindow?"回复窗口已结束":
    windowMs<60_000?"剩余不足 1 分钟":"剩余 "+Math.floor(windowMs/3600_000)+" 小时 "+Math.floor(windowMs%3600_000/60_000)+" 分钟";
  const canSend=ready&&inWindow&&!loading&&!reading&&!syncing&&!sending&&bytes>0&&bytes<=2048;

  function changePeer(id:string) {
    ++messageVersion.current;
    selected.current=id;
    setPeer(id);setMessages([]);setOlder(false);setReading(false);setReady(false);
    setError("");setInfo("");
  }
  function revoke() {
    ++listVersion.current;setLoading(false);
    changePeer("");setRows([]);setChannel(null);setDrafts({});receipts.current.clear();
  }
  function report(error:unknown) {
    if(error instanceof ApiError&&[401,403].includes(error.status))revoke();
    setError((error as Error).message);
  }
  async function load(nextPage=listPage.current,refresh=false) {
    const version=++listVersion.current;
    setLoading(true);
    try {
      const state=await api<Channel>("kf/state");
      if(version!==listVersion.current)return;
      const param=new URLSearchParams(window.location.search).get("customerId")??"";
      const params=new URLSearchParams({page:String(nextPage),pageSize:String(listPageSize)});
      if(param)params.set("customerId",param);
      const list=state.configured ? await api<RecordRow[]>("kf/conversations?"+params) : [];
      if(version!==listVersion.current)return;
      if(!state.configured){revoke();setChannel(state);return;}
      setChannel(state);setRows(list);setFilter(param);setPage(nextPage);listPage.current=nextPage;
      const active=selected.current;
      const next=param&&list.length===1?String(list[0].peer_key):list.some(row=>row.peer_key===active)?active:"";
      if(active!==next)changePeer(next);
      if(next&&(active!==next||refresh))await open(next);
    } catch(e){if(version===listVersion.current)report(e);}
    finally{if(version===listVersion.current)setLoading(false);}
  }
  async function open(id:string,before?:string) {
    if(id!==selected.current)return;
    const version=++messageVersion.current;
    setReading(true);
    try{
      const query=new URLSearchParams({limit:String(messagePageSize)});
      if(before)query.set("beforeId",before);
      const data=await api<RecordRow[]>("kf/conversations/"+id+"/messages?"+query);
      if(version!==messageVersion.current)return;
      const pane=stream.current;
      anchor.current=before&&pane?pane.scrollHeight-pane.scrollTop:null;
      setOlder(data.length===messagePageSize);
      const chronological=data.reverse();
      setMessages(old=>before?[...chronological,...old]:chronological);
      setReady(true);
    }catch(e){
      if(version===messageVersion.current){
        if(!before)setReady(false);
        report(e);
      }
    }finally{if(version===messageVersion.current)setReading(false);}
  }
  function select(id:string){
    if(selected.current===id||sendLock.current||syncLock.current)return;
    changePeer(id);
    if(id)void open(id);
    else requestAnimationFrame(()=>previousItem.current?.focus({preventScroll:true}));
  }
  useEffect(()=>{void load();return()=>{listVersion.current++;messageVersion.current++;selected.current="";};},[]);
  useEffect(()=>{
    if(peer&&window.matchMedia("(max-width: 620px)").matches){
      backButton.current?.closest("section")?.scrollIntoView({block:"start"});
      backButton.current?.focus({preventScroll:true});
    }
  },[peer]);
  useEffect(()=>{
    const pane=stream.current;
    if(!pane)return;
    pane.scrollTop=pane.scrollHeight-(anchor.current??0);
    anchor.current=null;
  },[messages]);
  useEffect(()=>{
    if(!inWindow)return;
    const timer=window.setTimeout(()=>tick(n=>n+1),Math.min(windowMs,60_000));
    return ()=>window.clearTimeout(timer);
  },[inWindow,windowMs]);
  async function sync(){
    if(syncLock.current||sendLock.current||loading)return;
    syncLock.current=true;setSyncing(true);setInfo("");setError("");
    try{
      const result=await jsonPost<{processed:number;has_more:boolean}>("kf/sync",{confirm:true});
      await load(listPage.current,true);
      setInfo("已同步 "+result.processed+" 条记录。"+(result.has_more?"还有下一页，可在一分钟后继续同步。":"已到本次同步末页。"));
    }catch(e){report(e);}
    finally{syncLock.current=false;setSyncing(false);}
  }
  async function send(e:FormEvent){
    e.preventDefault();
    if(!canSend||peer!==selected.current||sendLock.current||syncLock.current||Date.now()>=deadline)return;
    sendLock.current=true;setSending(true);setError("");setInfo("");
    try{
      // A lost response may hide an accepted message. Use the same receipt across reopens.
      const content=draft.trim(),previous=receipts.current.get(peer);
      const key=previous?.content===content?previous.key:requestId();
      receipts.current.set(peer,{content,key});
      const result=await jsonPost<RecordRow>("kf/conversations/"+peer+"/reply",{content,requestId:key});
      if(selected.current!==peer)return;
      const state=String(result.reply_state);
      if(state==="ACCEPTED"||state==="RECEIVED"){
        setDrafts(old=>({...old,[peer]:""}));receipts.current.delete(peer);
        setInfo(state==="ACCEPTED"?"企微已受理这条回复。":"回复已送达客户。");
      }else if(state==="FAILED"){
        receipts.current.delete(peer);setError("企微发送失败，请核对客服权限、接待状态和回复窗口。");
      }else setInfo("发送结果待核实，请勿重复发送。同步可查失败回执，未查到回执时请人工核对。");
      await open(peer);
    }catch(e){if(selected.current===peer)report(e);}
    finally{sendLock.current=false;setSending(false);}
  }
  return <PageFrame kind="workbench" label="微信客服渠道">
    <PageHeading title="微信客服会话" description="同步已授权客服账号的来信，在当前会话中回复客户。" actions={
      <div className="inline-actions">
        <button className="btn" disabled={loading||syncing||sending} onClick={()=>{setError("");setInfo("");void load(page,true);}}><RefreshCcw size={16}/>刷新记录</button>
        <button className="btn btn-primary" disabled={!channel?.configured||loading||syncing||sending} onClick={()=>void sync()}>{syncing?"同步中…":channel?.has_more?"同步下一页":"同步客服消息"}</button>
      </div>}/>
    {!peer&&<Feedback error={error} message={info}/>}
    {loading&&!channel?<p role="status">正在读取客服账号…</p>:!channel?.configured?
      <div className="panel panel-body"><p>连接企业已授权的微信客服账号后，可在此收发消息。</p><Link className="link-blue" href="/admin/settings">查看客服配置</Link></div>:
      <>
        {filter&&<p>当前查看客户 #{filter} 的客服会话。 <a className="link-blue" href="/admin/kf">查看全部客服会话</a></p>}
        <div className="channel-strip">
          <div className="channel-summary"><MessageCircle size={17}/><div><b>微信客服 · 增量同步</b>
            <small>最近同步 {formatDate(channel.last_sync_at)} · 消息保留 {channel.retention_days} 天{channel.has_more?" · 还有下一页":""}</small></div></div>
          <div className="channel-states">
            <span className="channel-state configured"><i/>渠道已授权</span>
            <span className="channel-state"><i/>回复窗口 48 小时</span>
            <span className="channel-state"><i/>单轮最多 5 条</span>
          </div>
        </div>
        <div className={styles.workspace+" inbox-grid inbox-redesign kf-workbench"+(peer?" is-thread-open":"")}>
          <section className="inbox-list" aria-label="客户会话列表">
            <div className="inbox-list-head">
              <div className="between"><h2>客户会话 <span className="count-label">{rows.length}</span></h2>
                <span className="small muted">{loading?"正在读取…":"第 "+page+" 页"}</span></div>
            </div>
            <div className="inbox-list-scroll">
              {rows.length===0?<Empty message={filter?"该客户尚未关联已同步的客服会话":"暂无已同步的客户来信"}/>:rows.map(r=>
                <button key={String(r.peer_key)} className={"inbox-item "+(peer===r.peer_key?"active":"")} aria-pressed={peer===r.peer_key}
                  disabled={loading||sending||syncing} onClick={e=>{previousItem.current=e.currentTarget;select(String(r.peer_key));}}>
                  <span className="inbox-avatar">{firstChar(String(r.customer_name||r.peer_key))}</span>
                  <span className="inbox-meta"><span className="inbox-item-heading">
                    <strong>{r.customer_name?String(r.customer_name):"客服客户 #"+String(r.peer_key).slice(0,10)}</strong>
                    <small>{formatDate(r.last_message_at)}</small></span>
                    <span className="inbox-item-preview"><small>{drafts[String(r.peer_key)]?.trim()&&<span className={styles.draft}>草稿</span>}{String(r.message_count)} 条记录</small></span>
                  </span>
                </button>)}
              {(page>1||rows.length===listPageSize)&&<div className="inline-actions">
                <button className="btn btn-sm" disabled={loading||sending||syncing||page===1} onClick={()=>void load(page-1)}>上一页</button>
                <span className="small muted">第 {page} 页</span><button className="btn btn-sm" disabled={loading||sending||syncing||rows.length<listPageSize} onClick={()=>void load(page+1)}>下一页</button>
              </div>}
            </div>
          </section>
          <section className="inbox-conversation" aria-label="会话内容">
            {!peer?<div className="inbox-placeholder"><span className="empty-illustration"><MessageCircle size={32}/></span><b>选择一个客户会话</b><p>从左侧列表打开来信，并按 48 小时窗口回复。</p></div>:<>
              <header className="inbox-convo-header">
                <div className="inbox-member-heading">
                  <button type="button" className="icon-btn inbox-back" ref={backButton} disabled={loading||sending||syncing} onClick={()=>select("")} aria-label="返回会话列表"><ArrowLeft size={20}/></button>
                  <span className="inbox-avatar">{firstChar(displayName)}</span>
                  <div><b>{displayName}</b><div className="muted small">微信客服 · 会话 {String(peer).slice(0,10)}</div></div>
                </div>
                <div className="inbox-header-actions">
                  <span className={"channel-state "+(inWindow?"configured":"")}><i/>{windowText}</span>
                  <button type="button" className="icon-btn" onClick={()=>{setError("");void load(page,true);}} disabled={loading||reading||sending||syncing} aria-label="刷新当前会话" title="刷新当前会话"><RefreshCcw size={16} className={reading?"spin":""}/></button>
                </div>
              </header>
              <Feedback error={error} message={info}/>
              <div className="inbox-stream" ref={stream} aria-label="消息记录" tabIndex={0}>
                {older&&messages.length>0&&<button className={styles.older+" btn btn-sm"} disabled={loading||reading||sending||syncing}
                  onClick={()=>{setError("");void open(peer,String(messages[0].id));}}>{reading?"正在读取…":"加载更早记录"}</button>}
                {reading&&messages.length===0?<p className="inbox-list-note" role="status">正在读取消息…</p>:null}
                {!reading&&messages.length===0?<Empty message={ready?"当前会话暂无消息记录":"读取失败，请刷新当前会话"}/>:messages.map(m=>{
                  const state=String(m.reply_state??"");
                  const outbound=Boolean(state);
                  const label=state?"客服工作台":originLabel(m.origin);
                  if(Number(m.origin)===4)return <p key={String(m.id)} className="inbox-timeline-caption">{String(m.content||"客服事件")}</p>;
                  return <div key={String(m.id)} className={"chat-line "+(outbound?"outbound":"inbound")}>
                    {!outbound&&<span className="chat-avatar">{firstChar(label)}</span>}
                    <div className="chat-message">
                      <small className="chat-source">{label} · {formatDate(m.message_at)}</small>
                      <div className="chat-bubble"><p>{String(m.recalled?"（已撤回）":m.content||"（无正文）")}</p></div>
                      {state&&<small className="chat-time"><Status value={state} label={delivery[state]??state}/>
                        {m.reply_error?<span className="muted"> · 失败代码 {String(m.reply_error)}</span>:null}</small>}
                    </div>
                    {outbound&&<span className="chat-avatar outbound-avatar">客服</span>}
                  </div>;
                })}
              </div>
              <form className="inbox-reply" onSubmit={send}>
                <Field label="回复客户"><textarea key={peer} rows={2} disabled={!inWindow||!ready} readOnly={sending} value={draft}
                  placeholder={inWindow?"输入回复内容…":"等待客户在当前客服账号发来新消息"}
                  onChange={e=>{const text=e.currentTarget.value;setDrafts(old=>({...old,[peer]:text}));}}/></Field>
                <div className="reply-actions">
                  {bytes>2048?<span role="alert" className={styles.warning}>回复超过 2048 UTF-8 字节，请缩短后发送。</span>:
                    <span className="small muted">{bytes>0?bytes+" / 2048 B · ":""}每轮最多回复 5 条</span>}
                  <SubmitButton busy={sending} disabled={!canSend}><Send size={15}/>发送回复</SubmitButton>
                </div>
              </form>
            </>}
          </section>
          <aside className="inbox-context" aria-label="会话上下文">
            <section className="context-card">
              <h2><UserRound size={17}/> 客户信息</h2>
              <div className="context-member"><span className="inbox-avatar">{firstChar(displayName)}</span>
                <div><b>{peer?displayName:"尚未选择会话"}</b><span className={"context-binding "+(customerId?"bound":"")}>{customerId?"已关联客户档案":"未关联客户档案"}</span></div>
              </div>
              <dl className="context-details">
                <div><dt>会话标识</dt><dd>{peer?String(peer).slice(0,16):"—"}</dd></div>
                <div><dt>消息条数</dt><dd>{current?String(current.message_count):"—"}</dd></div>
                <div><dt>最近消息</dt><dd>{formatDate(current?.last_message_at)}</dd></div>
                <div><dt>最近来信</dt><dd>{formatDate(current?.last_customer_message_at)}</dd></div>
              </dl>
              {customerId&&<Link className="btn context-link" href={"/admin/tasks?customerId="+customerId}>为该客户建单</Link>}
            </section>
            <section className="context-card">
              <h2><ClipboardList size={17}/> 关联客户档案</h2>
              {peer&&current?<KfCustomerLink key={peer} peer={peer} customerId={customerId} name={customerName} onChange={load}/>:
                <p>选择客户会话后可关联客户档案，回复与工单都会带上同一份上下文。</p>}
            </section>
            <section className="context-card context-notice">
              <h2><ShieldCheck size={17}/> 回复规则</h2>
              <p>客户在当前客服账号发来消息后开启 48 小时回复窗口，窗口内最多回复 5 条；超出上限需等客户再次发来消息。发送状态以企微回执为准。</p>
            </section>
          </aside>
        </div>
      </>}
  </PageFrame>;
}
