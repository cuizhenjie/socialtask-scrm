"use client";

import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import {api,type RecordRow} from "@/lib/api";
import {Feedback,Field} from "@/components/Ui";

export function KfCustomerLink({peer,customerId,name,onChange}:{peer:string;customerId:number|null;name:string;onChange:()=>Promise<void>}) {
  const [editing,setEditing]=useState(false), [q,setQ]=useState(""), [choices,setChoices]=useState<RecordRow[]>([]);
  const [target,setTarget]=useState(""), [busy,setBusy]=useState(false), [error,setError]=useState("");
  const search=useRef(0);
  useEffect(()=>{
    const count=++search.current;
    setChoices([]);setTarget("");setError("");
    if(!editing||!q.trim())return;
    const timer=setTimeout(()=>{
      api<RecordRow[]>("customers?"+new URLSearchParams({q:q.trim(),pageSize:"20"}))
        .then(rows=>{if(count===search.current)setChoices(rows.filter(c=>c.status!=="MERGED"));})
        .catch(e=>{if(count===search.current)setError((e as Error).message);});
    },180);
    return ()=>{clearTimeout(timer);search.current++;};
  },[editing,q]);
  async function save(next:number|null){
    setBusy(true);setError("");
    try{
      await api("kf/conversations/"+peer+"/customer",{method:"PUT",body:JSON.stringify({customerId:next,previousCustomerId:customerId})});
      setEditing(false);setQ("");await onChange();
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <div>
    <div className="inline-actions">
      {customerId&&<Link className="link-blue" href={"/admin/customers/"+customerId}>客户档案 · {name}</Link>}
      <button type="button" className="btn btn-sm" disabled={busy} onClick={()=>setEditing(!editing)}>{editing?"收起":customerId?"更改关联":"关联客户档案"}</button>
    </div>
    {editing&&<>
      <Field label="查找要关联的客户"><input value={q} onChange={e=>setQ(e.target.value)} placeholder="输入客户名称、编号或渠道 ID"/></Field>
      <Field label="核对客户档案"><select value={target} onChange={e=>setTarget(e.target.value)}>
        <option value="">请选择已核实身份的客户</option>
        {choices.map(c=><option key={String(c.id)} value={String(c.id)}>{String(c.nickname)} · {String(c.customer_no)}</option>)}
      </select></Field>
      <div className="inline-actions"><button type="button" className="btn btn-primary" disabled={!target||busy} onClick={()=>void save(Number(target))}>确认关联</button>
        {customerId&&<button type="button" className="btn" disabled={busy} onClick={()=>void save(null)}>解除关联</button>}</div>
    </>}
    <Feedback error={error}/>
  </div>;
}
