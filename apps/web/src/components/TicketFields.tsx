"use client";

import {useLayoutEffect,useRef,useState,type Dispatch,type SetStateAction} from "react";
import {UploadCloud} from "lucide-react";
import {Field} from "@/components/Ui";
import {uploadAttachment} from "@/lib/upload-attachment";
import type {RecordRow} from "@/lib/api";

export type TicketField = {key:string; label:string; phase:"DISPATCH"|"RESPONSE"; kind:"TEXT"|"HTTPS_URL"|"CHECKBOX"|"MATERIAL_PACKAGE"|"IMAGE"|"VIDEO"|"AUDIO"; required:boolean};
export type TicketTemplate = {key:string; version:number; title:string; fields:TicketField[]};
export type TicketSnapshot = {template:TicketTemplate; values:Record<string,unknown>};
type Values = Record<string,string|number|boolean>;
type Material = {title:string; body:string; hashtags:string; assetIds:number[]};

const MEDIA_ACCEPT:Record<string,string>={IMAGE:"image/png,image/jpeg",VIDEO:"video/mp4,video/webm,video/quicktime",AUDIO:"audio/mpeg,audio/mp4,audio/ogg,audio/wav"};
function mediaSrc(value:unknown){
 return typeof value==="number"?`/api/proxy/attachments/${value}`:String(value);
}

const labelKey=(text:string)=>text.replace(/\s+/g,"").replace(/[（(]必填[）)]/g,"");
/** 内置处理结果说明在表单上的名称：模板回传阶段另有名为「处理结果」的字段时改用不重名的名称。 */
export function resultNotesLabel(fields:TicketField[]|undefined){return fields?.some(f=>f.phase==="RESPONSE"&&labelKey(f.label)==="处理结果")?"整体处理说明（必填）":"处理结果（必填）";}
/** 不阻止发布的命名提醒：名称相同或与内置说明同名的字段，执行人填写时容易混淆。 */
export function fieldLabelWarnings(fields:TicketField[]){
 const warnings:string[]=[];const seen=new Map<string,string>();
 for(const f of fields){
  const key=labelKey(f.label);if(!key)continue;
  const name=`${f.phase}:${key}`;const taken=seen.get(name);
  if(taken!==undefined)warnings.push(`「${f.label}」与同阶段的「${taken}」名称相同，执行人填写时容易混淆，建议区分名称。`);
  else if(f.phase==="RESPONSE"&&key==="处理结果")warnings.push(`回传字段「处理结果」与内置的处理结果说明同名，执行人表单上内置项会显示为「整体处理说明」。`);
  seen.set(name,f.label);
 }
 return warnings;
}

/** 回传阶段内置的整体处理说明。模板里另有名为「处理结果」的回传字段时由调用方传入不重名的 label。 */
export function TicketResultNotes({value,onChange,label="处理结果（必填）"}:{value:string;onChange:(value:string)=>void;label?:string}){
 return <Field label={label}><textarea required minLength={3} value={value}
  onChange={event=>onChange(event.target.value)} placeholder="填写处理过程与解决结果"/></Field>;
}

type TicketFieldProps={
 fields:TicketField[];
 values:Values;
 onChange:Dispatch<SetStateAction<Values>>;
 packages?:RecordRow[];
 preview?:boolean;
 viewerId?:string;
 onUploadingChange?:(uploading:boolean)=>void;
};

export function TicketFields(props:TicketFieldProps){
 // Callers may rebuild the filtered array on each render. Only a schema change resets the controls.
 const schema=JSON.stringify(props.fields.map(({phase,key,kind})=>[phase,key,kind]));
 return <FieldInputs key={schema} {...props}/>;
}

function FieldInputs({fields,values,onChange,packages=[],preview=false,viewerId,onUploadingChange}:TicketFieldProps){
 const read=(key:string)=>Object.hasOwn(values,key)?values[key]:"";
 const pending=useRef(new Set<string>());
 const [busy,setBusy]=useState<ReadonlySet<string>>(()=>new Set());
 const uploading=busy.size>0;
 const [errors,setErrors]=useState<Record<string,string>>({});
 useLayoutEffect(()=>{
  const current=pending.current;
  return ()=>{current.clear();};
 },[]);
 useLayoutEffect(()=>{
  if(!uploading||!onUploadingChange)return;
  onUploadingChange(true);
  return ()=>onUploadingChange(false);
 },[uploading,onUploadingChange]);
 function update(key:string,value:string|number|boolean){
  onChange(current=>{
   const next={...current};
   if(value==="")delete next[key];else next[key]=value;
   return next;
  });
 }
 async function pick(key:string,file:File|undefined){
  const active=pending.current;
  if(!file||preview||active.has(key))return;
  active.add(key);setBusy(new Set(active));setErrors(x=>({...x,[key]:""}));
  try{
   const out=await uploadAttachment(file,"TICKET_MEDIA",viewerId);
   if(active.has(key))update(key,out.id);
  }catch(error){
   if(active.has(key))setErrors(x=>({...x,[key]:(error as Error).message}));
  }finally{
   if(active.delete(key))setBusy(new Set(active));
  }
 }
 return <>{fields.map(field=><Field key={field.key} label={field.label+(field.required?"（必填）":"")}>
  {field.kind==="MATERIAL_PACKAGE"?<select required={field.required} value={String(read(field.key))} onChange={e=>update(field.key,e.target.value?Number(e.target.value):"")}>
   <option value="">选择已审核素材包</option>{packages.map(p=><option key={String(p.id)} value={String(p.id)}>{String(p.title)}</option>)}
  </select>:field.kind==="CHECKBOX"?<select required={field.required} value={String(read(field.key))} onChange={e=>update(field.key,e.target.value===""?"":e.target.value==="true")}>
   <option value="">请选择</option><option value="true">是</option><option value="false">否</option>
  </select>:field.kind==="TEXT"?<textarea required={field.required} maxLength={3000} value={String(read(field.key))} onChange={e=>update(field.key,e.target.value)}/>
  :field.kind==="IMAGE"||field.kind==="VIDEO"||field.kind==="AUDIO"?<div className="media-field">
   <label className="upload-box media-upload">
    <UploadCloud size={20}/>
    <span role="status">{busy.has(field.key)?"正在上传…":`选择${field.kind==="IMAGE"?"图片":field.kind==="VIDEO"?"视频":"音频"}文件（不超过 50 MB）`}</span>
    <input type="file" aria-label={field.label} accept={MEDIA_ACCEPT[field.kind]} disabled={preview||busy.has(field.key)} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void pick(field.key,file);}}/>
   </label>
   {errors[field.key]?<small className="media-error" role="alert">{errors[field.key]}</small>:null}
   {Object.hasOwn(values,field.key)&&<div className="mobile-assets">
    {field.kind==="IMAGE"?<img src={mediaSrc(read(field.key))} alt={field.label} style={{maxWidth:"100%",maxHeight:180,borderRadius:8}}/>
     :field.kind==="VIDEO"?<video src={mediaSrc(read(field.key))} controls style={{maxWidth:"100%",maxHeight:180}}/>
     :<audio src={mediaSrc(read(field.key))} controls/>}
    <button type="button" className="btn btn-sm" disabled={busy.has(field.key)} onClick={()=>update(field.key,"")}>移除</button>
   </div>}
  </div>
  :<input type="url" required={field.required} maxLength={2000} value={String(read(field.key))} onChange={e=>update(field.key,e.target.value)} placeholder="https://"/>}
 </Field>)}</>;
}

export function DispatchSnapshot({snapshot}:{snapshot:TicketSnapshot}){
 return <div className="detail-content"><h3>{snapshot.template.title} · v{snapshot.template.version}</h3>
 {snapshot.template.fields.filter(f=>f.phase==="DISPATCH"&&Object.hasOwn(snapshot.values,f.key)).map(field=>{
  const value=snapshot.values[field.key];
  if(field.kind==="MATERIAL_PACKAGE"&&value&&typeof value==="object"){
   const material=value as Material;
   return <div key={field.key}><p><b>{field.label}：{material.title}</b></p><p>{material.body}</p><small>{material.hashtags}</small>
    <div className="mobile-assets">{material.assetIds.map(id=><a className="btn btn-sm" key={id} href={`/api/proxy/attachments/${id}`} target="_blank" rel="noreferrer">下载素材 #{id}</a>)}</div></div>;
  }
  if(field.kind==="IMAGE")return <div key={field.key}><p><b>{field.label}：</b></p><img src={mediaSrc(value)} alt={field.label} style={{maxWidth:"100%",maxHeight:240,borderRadius:8}}/></div>;
  if(field.kind==="VIDEO")return <div key={field.key}><p><b>{field.label}：</b></p><video src={mediaSrc(value)} controls style={{maxWidth:"100%",maxHeight:240}}/></div>;
  if(field.kind==="AUDIO")return <div key={field.key}><p><b>{field.label}：</b></p><audio src={mediaSrc(value)} controls/></div>;
  return <p key={field.key}><b>{field.label}：</b>{value===true?"是":value===false?"否":String(value??"")}</p>;
 })}
 </div>;
}
