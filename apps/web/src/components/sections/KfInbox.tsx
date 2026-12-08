"use client";

import {useEffect,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import {ArrowLeft,ClipboardList,MessageCircle,RefreshCcw,Send,ShieldCheck,UserRound} from "lucide-react";
import {api,formatDate,jsonPost,type RecordRow} from "@/lib/api";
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
  const [peer,setPeer]=useState(""), [draft,setDraft]=useState("");
  const [loading,setLoading]=useState(true), [reading,setReading]=useState(false);
  const [syncing,setSyncing]=useState(false), [sending,setSending]=useState(false);
  const [error,setError]=useState(""), [info,setInfo]=useState("");
  const [filter,setFilter]=useState(""), [page,setPage]=useState(1), [older,setOlder]=useState(false);
  const listPageSize=40, messagePageSize=50;
  const listVersion=useRef(0), messageVersion=useRef(0), replyKey=useRef(""), sendLock=useRef(false), syncLock=useRef(false);

  async function load(nextPage=page) {
    const version=++listVersion.current;
    setLoading(true);
    try {
      const state=await api<Channel>("kf/state");
      const param=new URLSearchParams(window.location.search).get("customerId")??"";
      const params=new URLSearchParams({page:String(nextPage),pageSize:String(listPageSize)});
      if(param)params.set("customerId",param);
      const list=state.configured ? await api<RecordRow[]>("kf/conversations?"+params) : [];
      if(version!==listVersion.current)return;
      setChannel(state);setRows(list);setFilter(param);setPage(nextPage);
      if(nextPage!==page||(peer&&!list.some(r=>r.peer_key===peer))) {
        ++messageVersion.current;setPeer("");setMessages([]);setDraft("");replyKey.current="";
      }
      if(param&&list.length===1){const id=String(list[0].peer_key);setPeer(id);await open(id);}
      if(param&&list.length===0){++messageVersion.current;setPeer("");setMessages([]);}
      if(!state.configured){++messageVersion.current;setPeer("");setMessages([]);setDraft("");}
    } catch(e){if(version===listVersion.current)setError((e as Error).message);}
    finally{if(version===listVersion.current)setLoading(false);}
  }
  async function open(id:string,before?:string) {
    const version=++messageVersion.current;
    setReading(true);
    try{
      const query=new URLSearchParams({limit:String(messagePageSize)});
      if(before)query.set("beforeId",before);
      const data=await api<RecordRow[]>("kf/conversations/"+id+"/messages?"+query);
      if(version===messageVersion.current){
        setOlder(data.length===messagePageSize);
        const chronological=data.reverse();
        setMessages(old=>before?[...chronological,...old]:chronological);
      }
    }catch(e){if(version===messageVersion.current)setError((e as Error).message);}
    finally{if(version===messageVersion.current)setReading(false);}
  }
  function select(id:string){
    setPeer(id);setMessages([]);setDraft("");setError("");setInfo("");replyKey.current="";
    void open(id);
  }
  // 移动端从会话返回列表：丢弃当前会话的草稿与请求号，避免旧草稿被下一段会话复用。
  function back(){
    ++messageVersion.current;setPeer("");setMessages([]);setDraft("");setError("");setInfo("");replyKey.current="";
  }
  useEffect(()=>{void load();return()=>{listVersion.current++;messageVersion.current++;};},[]);
  async function sync(){
    if(syncLock.current)return;
    syncLock.current=true;setSyncing(true);setInfo("");setError("");
    try{
      const result=await jsonPost<{processed:number;has_more:boolean}>("kf/sync",{confirm:true});
      await load();if(peer)await open(peer);
      setInfo("已同步 "+result.processed+" 条记录。"+(result.has_more?"还有下一页，可在一分钟后继续同步。":"已到本次同步末页。"));
    }catch(e){setError((e as Error).message);}
    finally{syncLock.current=false;setSyncing(false);}
  }
  async function send(e:FormEvent){
    e.preventDefault();
    if(!peer||!draft.trim()||sendLock.current)return;
    sendLock.current=true;setSending(true);setError("");setInfo("");
    if(!replyKey.current)replyKey.current=crypto.randomUUID();
    try{
      const result=await jsonPost<RecordRow>("kf/conversations/"+peer+"/reply",{content:draft,requestId:replyKey.current});
      const state=String(result.reply_state);
      if(state==="ACCEPTED"){setDraft("");replyKey.current="";setInfo("企微已受理这条回复。");}
      else if(state==="FAILED"){replyKey.current="";setError("企微发送失败，请核对客服权限、接待状态和回复窗口。");}
      else setInfo("发送结果待核实。同步可查失败回执，未查到回执时请人工核对。");
      await open(peer);
    }catch(e){setError((e as Error).message);}
    finally{sendLock.current=false;setSending(false);}
  }
  const current=rows.find(r=>r.peer_key===peer);
  const customerId=current&&current.customer_id!=null?Number(current.customer_id):null;
  const customerName=String(current?.customer_name??"");
  const displayName=customerName||"客服客户 #"+String(peer).slice(0,10);
  const inWindow=Boolean(current?.last_customer_message_at&&Date.now()-Date.parse(String(current.last_customer_message_at))<48*3600_000);
  const windowMs=current?.last_customer_message_at
    ?Math.max(0,48*3600_000-(Date.now()-Date.parse(String(current.last_customer_message_at)))):0;
  const windowText=current?.last_customer_message_at
    ?(windowMs>0?"剩余 "+Math.floor(windowMs/3600_000)+" 小时 "+Math.floor(windowMs%3600_000/60_000)+" 分钟":"回复窗口已结束"):"";
  // 回复条数只有在整页消息都在窗口内时才是准确值，否则只显示规则说明。
  const replied=messages.filter(m=>m.reply_state).length;
  const quotaKnown=Boolean(peer)&&!older&&messages.length<messagePageSize;
  return <PageFrame kind="workbench" label="微信客服渠道">
    <PageHeading title="微信客服会话" description="同步已授权客服账号的来信，在当前会话中回复客户。" actions={
      <div className="inline-actions">
        <button className="btn" disabled={loading||syncing||sending} onClick={()=>{setError("");void load();if(peer)void open(peer);}}><RefreshCcw size={16}/>刷新记录</button>
        <button className="btn btn-primary" disabled={!channel?.configured||syncing||sending} onClick={()=>void sync()}>{syncing?"同步中…":channel?.has_more?"同步下一页":"同步客服消息"}</button>
      </div>}/>
    <Feedback error={error} message={info}/>
    {loading&&!channel?<p role="status">正在读取客服账号…</p>:!channel?.configured?
      <div className="panel panel-body"><p>连接企业已授权的微信客服账号后，可在此收发消息。</p><Link className="link-blue" href="/admin/settings">查看客服配置</Link></div>:
      <>
        {filter&&<p>当前查看客户 #{filter} 的客服会话。 <a className="link-blue" href="/admin/kf">查看全部客服会话</a></p>}
        <div className="channel-strip">
          <div className="channel-summary"><MessageCircle size={17}/><div><b>微信客服 · 只读增量同步</b>
            <small>最近同步 {formatDate(channel.last_sync_at)} · 消息保留 {channel.retention_days} 天{channel.has_more?" · 还有下一页":""}</small></div></div>
          <div className="channel-states">
            <span className="channel-state configured"><i/>渠道已授权</span>
            <span className="channel-state"><i/>回复窗口 48 小时</span>
            <span className="channel-state"><i/>单轮最多 5 条</span>
          </div>
        </div>
        <div className={"inbox-grid inbox-redesign kf-workbench"+(peer?" is-thread-open":"")}>
          <section className="inbox-list" aria-label="客户会话列表">
            <div className="inbox-list-head">
              <div className="between"><h2>客户会话 <span className="count-label">{rows.length}</span></h2>
                <span className="small muted">{loading?"正在读取…":"只读同步"}</span></div>
              <p className="inbox-list-summary"><span>第 {page} 页 · 每页 {listPageSize} 条</span><span>{rows.length} 个会话</span></p>
            </div>
            <div className="inbox-list-scroll">
              {rows.length===0?<Empty message={filter?"该客户尚未关联已同步的客服会话":"暂无已同步的客户来信"}/>:rows.map(r=>
                <button key={String(r.peer_key)} className={"inbox-item "+(peer===r.peer_key?"active":"")} aria-pressed={peer===r.peer_key}
                  disabled={sending||syncing} onClick={()=>select(String(r.peer_key))}>
                  <span className="inbox-avatar">{firstChar(String(r.customer_name||r.peer_key))}</span>
                  <span className="inbox-meta"><span className="inbox-item-heading">
                    <strong>{r.customer_name?String(r.customer_name):"客服客户 #"+String(r.peer_key).slice(0,10)}</strong>
                    <small>{formatDate(r.last_message_at)}</small></span>
                    <span className="inbox-item-preview"><small>{String(r.message_count)} 条记录</small></span>
                  </span>
                </button>)}
              {(page>1||rows.length===listPageSize)&&<div className="inline-actions">
                <button className="btn btn-sm" disabled={loading||sending||page===1} onClick={()=>void load(page-1)}>上一页</button>
                <span className="small muted">第 {page} 页</span><button className="btn btn-sm" disabled={loading||sending||rows.length<listPageSize} onClick={()=>void load(page+1)}>下一页</button>
              </div>}
            </div>
          </section>
          <section className="inbox-conversation" aria-label="会话内容">
            {!peer?<div className="inbox-placeholder"><span className="empty-illustration"><MessageCircle size={32}/></span><b>选择一个客户会话</b><p>从左侧列表打开来信，并按 48 小时窗口回复。</p></div>:<>
              <header className="inbox-convo-header">
                <div className="inbox-member-heading">
                  <button type="button" className="icon-btn inbox-back" onClick={back} aria-label="返回会话列表"><ArrowLeft size={20}/></button>
                  <span className="inbox-avatar">{firstChar(displayName)}</span>
                  <div><b>{displayName}</b><div className="muted small">微信客服 · 会话 {String(peer).slice(0,10)}</div></div>
                </div>
                <div className="inbox-header-actions">
                  <span className={"channel-state "+(inWindow?"configured":"")}><i/>{windowText||"等待客户来信"}</span>
                  <button type="button" className="icon-btn" onClick={()=>void open(peer)} disabled={reading||sending} aria-label="刷新当前会话" title="刷新当前会话"><RefreshCcw size={16} className={reading?"spin":""}/></button>
                </div>
              </header>
              <div className="inbox-stream" aria-label="消息记录" tabIndex={0}>
                {reading&&messages.length===0?<p className="inbox-list-note" role="status">正在读取消息…</p>:null}
                {!reading&&messages.length===0?<Empty message="当前会话暂无消息记录"/>:messages.map(m=>{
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
                {peer&&older&&messages.length>0&&<button className="btn btn-sm" disabled={reading||sending}
                  onClick={()=>void open(peer,String(messages[0].id))}>加载更早记录</button>}
              </div>
              <form className="inbox-reply" onSubmit={send}>
                <div className="reply-heading"><b>回复窗口</b>
                  <span className="small muted">{inWindow?windowText:"等待客户在当前客服账号发来新消息"}</span></div>
                <Field label="回复客户"><textarea rows={3} disabled={sending||!inWindow} value={draft}
                  placeholder={inWindow?"输入回复内容":"等待客户在当前客服账号发来新消息"}
                  onChange={e=>{replyKey.current="";setDraft(e.target.value);}}/></Field>
                <div className="reply-actions">
                  <span className="small muted">客户来信后 48 小时内最多回复 5 条{quotaKnown?"，本轮已回复 "+replied+" 条":""}。是否可发由企微按当前接待状态判定。</span>
                  <SubmitButton busy={sending} disabled={!inWindow||!draft.trim()||syncing}><Send size={15}/>发送回复</SubmitButton>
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
