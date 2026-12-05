"use client";
import {useEffect,useState,useRef,type FormEvent} from "react";
import {api,jsonPost,type RecordRow} from "@/lib/api";
import {Feedback,Field,Modal} from "@/components/Ui";

type Preview={selection:string;recipients:Array<{id:number;name:string}>};
export function InternalBroadcast({bot,onClose,onQueued}:{bot:boolean;onClose:()=>void;onQueued:(count:number)=>void}){
  const [groups,setGroups]=useState<RecordRow[]>([]),[tags,setTags]=useState<RecordRow[]>([]);
  const [group,setGroup]=useState(""),[tag,setTag]=useState(""),[body,setBody]=useState("");
  const [preview,setPreview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState(""),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false);
  const request=useRef(""),inFlight=useRef(false);
  useEffect(()=>{
    let current=true;
    Promise.all([api<RecordRow[]>("people/groups"),api<RecordRow[]>("people/tags")])
      .then(([g,t])=>{if(current){setGroups(g);setTags(t);setLoaded(true);}})
      .catch(e=>{if(current)setError(e.message);});
    return()=>{current=false;};
  },[]);
  const byteCount=new TextEncoder().encode(body.trim()).length;
  async function submit(e:FormEvent){
    e.preventDefault();
    if(inFlight.current||!loaded||(!group&&!tag)||byteCount===0||byteCount>2048)return;
    if(preview&&(!confirmed||!preview.recipients.length||!request.current))return;
    setError("");inFlight.current=true;setBusy(true);
    const scope={groupId:group?Number(group):null,tagId:tag?Number(tag):null};
    try{
      if(!preview){
        const snapshot=await jsonPost<Preview>("notifications/internal-broadcast/preview",scope);
        request.current=crypto.randomUUID();setPreview(snapshot);
      }else{
        const result=await jsonPost<{queued:number}>("notifications/internal-broadcast",
          {...scope,content:body,confirmed:true,selection:preview.selection,requestId:request.current});
        onQueued(result.queued);
      }
    }catch(e){setError((e as Error).message);}
    finally{inFlight.current=false;setBusy(false);}
  }
  return <Modal title="企业微信内部群发" onClose={()=>{if(!inFlight.current)onClose();}}>
    <form onSubmit={submit}>
      <div className="info-note">按人员分组或标签给在用成员逐人发送私信，两项同时选择时取交集。每次最多 100 人。{bot?"发送渠道为智能机器人，成员须已绑定企微并与当前机器人建立单聊。":"发送渠道为企业微信自建应用，成员须已绑定企微。"}</div>
      <div className="form-grid">
        <Field label="人员分组"><select value={group} disabled={!loaded||busy||!!preview} onChange={e=>setGroup(e.target.value)}><option value="">不按分组限制</option>{groups.map(g=><option key={String(g.id)} value={String(g.id)}>{String(g.name)}</option>)}</select></Field>
        <Field label="人员标签"><select value={tag} disabled={!loaded||busy||!!preview} onChange={e=>setTag(e.target.value)}><option value="">不按标签限制</option>{tags.map(t=><option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}</select></Field>
      </div>
      {!group&&!tag&&<div className="info-note">请至少选择一个人员分组或人员标签。两项都不限制会发给全部在用成员，因此不能直接发送。</div>}
      <Field label="内部消息"><textarea required rows={4} value={body} maxLength={800} disabled={busy||!!preview} onChange={e=>setBody(e.target.value)}/></Field>
      <small className="muted">{byteCount}/2048 B</small>
      {preview&&<><p><b>接收预览：{preview.recipients.length} 人</b></p>
        {preview.recipients.length>0&&<><ul style={{maxHeight:160,overflow:"auto"}}>{preview.recipients.map(r=><li key={r.id}>{r.name}（#{r.id}）</li>)}</ul>
          <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> 我已核对以上接收人，并确认加入发送队列</label></>}
      </>}
      <Feedback error={error}/>
      <div className="form-actions">
        {preview?<button type="button" className="btn" disabled={busy} onClick={()=>{setPreview(null);setConfirmed(false);setError("");}}>返回编辑</button>:null}
        <button type="submit" className="btn btn-primary" disabled={busy||!loaded||(!group&&!tag)||!byteCount||byteCount>2048||!!preview&&(!preview.recipients.length||!confirmed)}>{preview?"确认入队":"预览接收人"}</button>
      </div>
    </form>
  </Modal>;
}
