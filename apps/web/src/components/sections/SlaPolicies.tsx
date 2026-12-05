"use client";
import Link from "next/link";
import {PageFrame} from "@/components/DesignSystem";
import {useState,type FormEvent} from "react";
import {Plus,Settings2,RefreshCcw} from "lucide-react";
import {api,jsonPost,type RecordRow,display,typeMap} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {PageHeading,Modal,Field,Feedback,SubmitButton,Table,Status} from "@/components/Ui";
type PolicyForm={name:string,taskType:string,priority:string,responseMinutes:number,resolutionMinutes:number,calendarMode:string,timezone:string,businessStart:string,businessEnd:string,workingDays:string,enabled:boolean,responseWarningMinutes:number,resolutionWarningMinutes:number,closedDates:string,openDates:string,escalationMinutes:string};
const empty:PolicyForm={name:"",taskType:"ALL",priority:"NORMAL",responseMinutes:120,resolutionMinutes:1440,calendarMode:"24X7",timezone:"Asia/Shanghai",businessStart:"09:00",businessEnd:"18:00",workingDays:"1,2,3,4,5",enabled:true,responseWarningMinutes:30,resolutionWarningMinutes:60,closedDates:"",openDates:"",escalationMinutes:""};
export default function SlaPolicies(){
 const{rows,loading,error,reload}=useRows("sla/policies"),action=useAction();
 const[open,setOpen]=useState(false),[selected,setSelected]=useState<RecordRow|null>(null),[form,setForm]=useState<PolicyForm>(empty);
 // 修改任何输入项即清掉上一次保存留下的错误，避免浏览器拦截提交时仍显示旧错误。
 function set<K extends keyof PolicyForm>(key:K,value:PolicyForm[K]){if(action.error)action.reset();setForm(v=>({...v,[key]:value}));}
 function edit(row?:RecordRow){action.reset();setSelected(row||null);setForm(row?{
  name:String(row.name),taskType:String(row.task_type),priority:String(row.priority),responseMinutes:Number(row.response_minutes),resolutionMinutes:Number(row.resolution_minutes),
  calendarMode:String(row.calendar_mode),timezone:String(row.timezone),businessStart:String(row.business_start),businessEnd:String(row.business_end),workingDays:String(row.working_days),enabled:Boolean(row.enabled),responseWarningMinutes:Number(row.response_warning_minutes||0),resolutionWarningMinutes:Number(row.resolution_warning_minutes||0),closedDates:String(row.closed_dates||""),openDates:String(row.open_dates||""),escalationMinutes:String(row.escalation_minutes||"")
 }:empty);setOpen(true);}
 async function submit(e:FormEvent){e.preventDefault();const result=await action.run(()=>selected?
  api(`sla/policies/${selected.id}`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)}):jsonPost("sla/policies",form),"SLA 策略已保存");
  if(result){setOpen(false);reload();}}
 return <PageFrame kind="settings" label="工单 SLA 策略"><PageHeading eyebrow="SLA / SERVICE LEVEL" title="工单 SLA 策略" description="按工单类型与优先级设定首次响应和解决时限。支持 7×24 与工作时段日历，已有工单保持创建时的策略快照。" actions={<div className="inline-actions" style={{margin:0}}><button className="btn" onClick={reload}><RefreshCcw size={15}/> 刷新</button><button className="btn btn-primary" onClick={()=>edit()}><Plus size={15}/> 新建策略</button></div>}/>
 <div className="info-note" style={{marginBottom:15}}>首次响应 = 执行人第一次提交结果；解决完成 = 管理员审核通过。审核等待阶段默认计时；支持人工配置休息/调休日期、带原因暂停和多级工作台升级。节假日不自动同步，业务截止时间独立。优先匹配相同类型与优先级的策略，找不到时使用 ALL 通用策略。执行人的企微预警与违约提醒由部署开关控制，可在<Link className="link-blue" href="/admin/settings#settings-bot">全局系统设置</Link>查看状态。</div>
 <Feedback error={error}/>{loading?<p className="muted" role="status">载入 SLA 策略…</p>:<Table head={["策略","工单类型","优先级","首次响应","解决时限","计时方式","工作时间","启用","操作"]} rows={rows.map(p=>[
 <b key="name">{String(p.name)}</b>,display(p.task_type,typeMap),<span className={`tiny-tag priority-${String(p.priority).toLowerCase()}`} key="pr">{display(p.priority)}</span>,`${p.response_minutes} 分钟`,`${p.resolution_minutes} 分钟`,String(p.calendar_mode)==="24X7"?"7×24":"工作时间",String(p.calendar_mode)==="24X7"?"全天":`${p.business_start}–${p.business_end} · ${p.working_days}`,
 <Status key="enabled" value={p.enabled?"ACTIVE":"INACTIVE"}/>,<button key="edit" className="btn btn-sm" onClick={()=>edit(p)}><Settings2 size={14}/> 配置</button>
 ])}/>}
 {open&&<Modal title={selected?"编辑 SLA 策略":"新增 SLA 策略"} onClose={()=>setOpen(false)}><form onSubmit={submit}>
  <Field label="策略名称"><input required value={form.name} onChange={e=>set("name",e.target.value)}/></Field>
  <fieldset className="form-grid"><legend className="section-label">适用范围与时限</legend><Field label="工单类型"><select value={form.taskType} onChange={e=>set("taskType",e.target.value)}><option value="ALL">全部类型（默认）</option>{["PUBLISH","OFFICIAL_COMMENT","CONTACT_AUTHOR","CONTACT_ASSISTANT","FOLLOWUP","SERVICE_TICKET"].map(x=><option key={x} value={x}>{display(x,typeMap)}</option>)}</select></Field><Field label="优先级"><select value={form.priority} onChange={e=>set("priority",e.target.value)}><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select></Field>
  <Field label="首次响应时限（分钟）"><input required type="number" min={1} max={525600} value={form.responseMinutes} onChange={e=>set("responseMinutes",Number(e.target.value))}/></Field><Field label="解决时限（分钟）"><input required type="number" min={1} max={525600} value={form.resolutionMinutes} onChange={e=>set("resolutionMinutes",Number(e.target.value))}/></Field></fieldset>
  <fieldset className="form-grid"><legend className="section-label">提前预警</legend><Field label="首次响应提前预警（分钟，0 关闭）"><input type="number" min={0} max={form.responseMinutes} value={form.responseWarningMinutes} onChange={e=>set("responseWarningMinutes",Number(e.target.value))}/></Field><Field label="解决时限提前预警（分钟，0 关闭）"><input type="number" min={0} max={form.resolutionMinutes} value={form.resolutionWarningMinutes} onChange={e=>set("resolutionWarningMinutes",Number(e.target.value))}/></Field></fieldset>
  <Field label="日历模式"><select value={form.calendarMode} onChange={e=>{if(action.error)action.reset();setForm(v=>({...v,calendarMode:e.target.value,...(e.target.value==="24X7"?{closedDates:"",openDates:""}:{})}))}}><option value="24X7">7×24 持续计时</option><option value="BUSINESS_HOURS">工作时段内计时</option></select></Field>
  {form.calendarMode==="BUSINESS_HOURS"&&<><Field label="时区"><input required value={form.timezone} onChange={e=>set("timezone",e.target.value)} placeholder="Asia/Shanghai"/></Field><div className="form-grid"><Field label="上班开始"><input type="time" value={form.businessStart} onChange={e=>set("businessStart",e.target.value)}/></Field><Field label="下班结束"><input type="time" value={form.businessEnd} onChange={e=>set("businessEnd",e.target.value)}/></Field></div><Field label="工作日（周一=1，周日=7）"><input value={form.workingDays} onChange={e=>set("workingDays",e.target.value)} placeholder="1,2,3,4,5"/></Field><Field label="休息日（含法定节假日，人工维护）" tip="YYYY-MM-DD，逗号或换行分隔；新工单快照生效"><textarea value={form.closedDates} onChange={e=>set("closedDates",e.target.value)} placeholder="2027-01-01"/></Field><Field label="额外工作日（调休）" tip="用于周末调休补班；不得与休息日重叠"><textarea value={form.openDates} onChange={e=>set("openDates",e.target.value)} placeholder="2027-01-02"/></Field></>}
  <Field label="多级升级（违约后分钟数）" tip="例如 15,60,120；最多五级，递增。仅生成工作台通知，不自动发企微"><input value={form.escalationMinutes} onChange={e=>set("escalationMinutes",e.target.value)} placeholder="15,60,120"/></Field>
  <label className="check-line"><input type="checkbox" checked={form.enabled} onChange={e=>set("enabled",e.target.checked)}/> 启用策略（只影响新任务或重新调整优先级的待处理任务）</label>
  <Feedback error={action.error} message={action.message}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setOpen(false)}>取消</button><SubmitButton busy={action.busy}>保存策略</SubmitButton></div>
 </form></Modal>}
 </PageFrame>;
}
