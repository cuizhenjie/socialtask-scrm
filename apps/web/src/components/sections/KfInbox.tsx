"use client";

import {useEffect,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import {MessageCircle, RefreshCcw, Send} from "lucide-react";
import {api,formatDate,jsonPost,type RecordRow} from "@/lib/api";
import {KfCustomerLink} from "./KfCustomerLink";
import {PageFrame} from "@/components/DesignSystem";
import {Empty,Feedback,Field,PageHeading,SubmitButton,Table} from "@/components/Ui";

type Channel = {configured:boolean;retention_days:number;last_sync_at?:string;has_more:boolean};
const delivery: Record<string,string> = {
  SENDING:"正在提交", ACCEPTED:"平台已受理", FAILED:"发送失败", UNKNOWN:"结果待核实",
};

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
  const inWindow=Boolean(current?.last_customer_message_at&&Date.now()-Date.parse(String(current.last_customer_message_at))<48*3600_000);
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
        <p className="muted small">最近同步 {formatDate(channel.last_sync_at)} · 消息保留 {channel.retention_days} 天</p>
        <div className="data-grid kf-grid">
          <section className="panel"><div className="panel-head"><h2 className="panel-title">客户会话</h2></div>
            <div className="panel-body">{rows.length===0?<Empty message={filter?"该客户尚未关联已同步的客服会话":"暂无已同步的客户来信"}/>:rows.map(r=>
              <button key={String(r.peer_key)} className={"inbox-item "+(peer===r.peer_key?"active":"")} aria-pressed={peer===r.peer_key}
                disabled={sending||syncing} onClick={()=>select(String(r.peer_key))}>
                <MessageCircle size={18}/><span className="inbox-meta"><strong>{r.customer_name?String(r.customer_name):"客服客户 #"+String(r.peer_key).slice(0,10)}</strong>
                <small>{String(r.message_count)} 条记录 · {formatDate(r.last_message_at)}</small></span>
              </button>)}
              {(page>1||rows.length===listPageSize)&&<div className="inline-actions">
                <button className="btn btn-sm" disabled={loading||sending||page===1} onClick={()=>void load(page-1)}>上一页</button>
                <span>第 {page} 页</span><button className="btn btn-sm" disabled={loading||sending||rows.length<listPageSize} onClick={()=>void load(page+1)}>下一页</button>
              </div>}</div>
          </section>
          <section className="panel"><div className="panel-head"><h2 className="panel-title">会话记录</h2></div>
            <div className="panel-body">{!peer?<Empty message="选择客户会话查看来信"/>:reading?<p role="status">正在读取消息…</p>:
              <Table head={["来源","内容","时间","状态"]} rows={messages.map(m=>[
                m.reply_state?"客服工作台":Number(m.origin)===3?"微信客户":Number(m.origin)===5?"接待人员":"客服事件",
                String(m.recalled?"（已撤回）":m.content||"（无正文）"),formatDate(m.message_at),
                delivery[String(m.reply_state)]??"已同步",
              ])}/>}
              {peer&&older&&messages.length>0&&<button className="btn btn-sm" disabled={reading||sending}
                onClick={()=>void open(peer,String(messages[0].id))}>加载更早记录</button>}
              {peer&&current&&<KfCustomerLink key={peer} peer={peer} customerId={current.customer_id==null?null:Number(current.customer_id)}
                name={String(current.customer_name??"")} onChange={load}/>}
              {peer&&<form onSubmit={send}>
                <Field label="回复客户"><textarea rows={3} disabled={sending||!inWindow} value={draft}
                  placeholder={inWindow?"输入回复内容":"等待客户在当前客服账号发来新消息"}
                  onChange={e=>{replyKey.current="";setDraft(e.target.value);}}/></Field>
                <p className="muted small">客户来信后 48 小时内最多回复 5 条。是否可发由企微按当前接待状态判定。</p>
                <SubmitButton busy={sending} disabled={!inWindow||!draft.trim()||syncing}><Send size={15}/>发送回复</SubmitButton>
              </form>}
            </div>
          </section>
        </div>
      </>}
  </PageFrame>;
}
