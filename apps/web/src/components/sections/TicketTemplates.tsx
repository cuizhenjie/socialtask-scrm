"use client";
import {PageFrame} from "@/components/DesignSystem";
import {useEffect,useState,type FormEvent} from "react";
import {api,jsonPost} from "@/lib/api";
import {useAction} from "@/lib/hooks";
import {Feedback,Field,PageHeading,SubmitButton} from "@/components/Ui";
import type {TicketField,TicketTemplate} from "@/components/TicketFields";

const empty=():TicketField=>({key:"",label:"",phase:"DISPATCH",kind:"TEXT",required:true});
const fresh=()=>({key:"",version:0,title:"",fields:[empty()]});
export default function TicketTemplates(){
 const [templates,setTemplates]=useState<TicketTemplate[]>([]),[draft,setDraft]=useState<TicketTemplate>(fresh),[loadError,setLoadError]=useState(""),[loading,setLoading]=useState(true);
 const action=useAction();
 useEffect(()=>{api<TicketTemplate[]>("ticket-templates").then(setTemplates).catch(e=>setLoadError(e.message)).finally(()=>setLoading(false));},[]);
 function change(index:number,patch:Partial<TicketField>){
  setDraft(x=>({...x,fields:x.fields.map((f,i)=>i===index?{...f,...patch}:f)}));
 }
 function reorder(index:number,step:number){
  setDraft(x=>{
   const fields=[...x.fields], target=index+step;
   if(target<0||target>=fields.length)return x;
   [fields[index],fields[target]]=[fields[target],fields[index]];
   return {...x,fields};
  });
 }
 async function publish(e:FormEvent){
  e.preventDefault();
  const out=await action.run(()=>jsonPost<TicketTemplate>("ticket-templates",{key:draft.key,title:draft.title,expectedVersion:draft.version,fields:draft.fields}),"模板版本已发布");
  if(out){setTemplates(list=>[...list.filter(t=>t.key!==out.key),out].sort((a,b)=>a.key.localeCompare(b.key)));setDraft(out);}
 }
 return <PageFrame kind="settings" label="工单模板"><PageHeading eyebrow="TICKETS / TEMPLATES" title="工单模板" description="配置下发说明、已审核素材包与执行人回传字段。发布新版本不会改变旧工单。" actions={<button type="button" className="btn btn-primary" onClick={()=>{action.reset();setDraft(fresh());}}>新建模板</button>}/>
 <Feedback error={loadError}/>
 <section className="template-bar" aria-labelledby="template-draft-label">
  <div><h2 className="panel-title" id="template-draft-label">{draft.version>0?`正在编辑：${draft.title||draft.key} · v${draft.version}`:"新建模板草稿"}</h2><small>选择已发布模板继续编辑，或填写字段后发布新版本</small></div>
  <div className="inline-actions" role="group" aria-label="已发布模板">{templates.map(t=><button type="button" className="btn btn-sm" key={t.key} aria-pressed={draft.key===t.key&&draft.version===t.version} onClick={()=>{action.reset();setDraft(t);}}>{t.title} · v{t.version}</button>)}{loading?<small className="muted" role="status">正在读取模板…</small>:!loadError&&templates.length===0&&<small className="muted">还没有已发布模板</small>}</div>
 </section>
 <form onSubmit={publish} aria-labelledby="template-draft-label">
 <div className="form-grid"><Field label="模板标识"><input required pattern="[a-z][a-z0-9_]{0,39}" maxLength={40} readOnly={draft.version>0} value={draft.key} onChange={e=>setDraft(x=>({...x,key:e.target.value}))}/></Field>
 <Field label="模板名称"><input required maxLength={100} value={draft.title} onChange={e=>setDraft(x=>({...x,title:e.target.value}))}/></Field></div>
 {draft.fields.map((f,i)=><fieldset className="record-card" key={i}><legend className="section-label">字段 {i+1}</legend>
 <div className="form-grid">
 <Field label="字段标识"><input required pattern="[a-z][a-z0-9_]{0,39}" maxLength={40} value={f.key} onChange={e=>change(i,{key:e.target.value})}/></Field>
 <Field label="字段名称"><input required maxLength={100} value={f.label} onChange={e=>change(i,{label:e.target.value})}/></Field>
 <Field label="使用阶段"><select value={f.phase} onChange={e=>{const phase=e.target.value as TicketField["phase"];change(i,{phase,kind:phase==="RESPONSE"&&f.kind==="MATERIAL_PACKAGE"?"TEXT":f.kind});}}><option value="DISPATCH">下发</option><option value="RESPONSE">回传</option></select></Field>
 <Field label="字段类型"><select value={f.kind} onChange={e=>change(i,{kind:e.target.value as TicketField["kind"]})}><option value="TEXT">文字</option><option value="HTTPS_URL">外部文章链接</option><option value="IMAGE">图片</option><option value="VIDEO">视频</option><option value="AUDIO">音频</option><option value="CHECKBOX">是/否</option>{f.phase==="DISPATCH"&&<option value="MATERIAL_PACKAGE">已审核素材包</option>}</select></Field>
 </div>
 <label className="check-line"><input type="checkbox" checked={f.required} onChange={e=>change(i,{required:e.target.checked})}/> 必填</label>
 <div className="inline-actions"><button type="button" className="btn btn-sm" disabled={i===0} onClick={()=>reorder(i,-1)}>上移</button><button type="button" className="btn btn-sm" disabled={i===draft.fields.length-1} onClick={()=>reorder(i,1)}>下移</button><button type="button" className="btn btn-sm" disabled={draft.fields.length===1} onClick={()=>setDraft(x=>({...x,fields:x.fields.filter((_,j)=>j!==i)}))}>移除</button></div>
 </fieldset>)}
 <div className="inline-actions"><button type="button" className="btn" disabled={draft.fields.length>=30} onClick={()=>setDraft(x=>({...x,fields:[...x.fields,empty()]}))}>添加字段</button><SubmitButton busy={action.busy}>发布 v{draft.version+1}</SubmitButton></div>
 <Feedback error={action.error} message={action.message}/>
 </form></PageFrame>;
}
