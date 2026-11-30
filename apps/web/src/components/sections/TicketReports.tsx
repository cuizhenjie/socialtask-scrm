"use client";
import {PageFrame} from "@/components/DesignSystem";
import {useEffect,useState} from "react";
import {BarChart3,RefreshCcw,Clock3,AlertTriangle,CheckCircle2,ClipboardList} from "lucide-react";
import {api,display,typeMap,type RecordRow} from "@/lib/api";
import {Feedback,PageHeading,Table} from "@/components/Ui";
type TicketReport={summary:RecordRow,by_status:RecordRow[],by_type:RecordRow[],by_group:RecordRow[],by_priority:RecordRow[],by_assignee:RecordRow[],daily:RecordRow[]};
export default function TicketReports(){
 const[from,setFrom]=useState(""),[to,setTo]=useState(""),[group,setGroup]=useState(""),[tag,setTag]=useState(""),[type,setType]=useState(""),[status,setStatus]=useState("");
 const[groups,setGroups]=useState<RecordRow[]>([]),[tags,setTags]=useState<RecordRow[]>([]);
 const[report,setReport]=useState<TicketReport|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{api<RecordRow[]>("people/groups").then(setGroups).catch(()=>{});api<RecordRow[]>("people/tags").then(setTags).catch(()=>{});},[]);
 function load(){const params=new URLSearchParams();if(from)params.set("from",from);if(to)params.set("to",to);if(group)params.set("group",group);if(tag)params.set("tagId",tag);if(type)params.set("type",type);if(status)params.set("status",status);
  setBusy(true);setError("");api<TicketReport>("reports/tickets"+(params.size?"?"+params.toString():"")).then(setReport).catch(e=>setError(e.message)).finally(()=>setBusy(false));}
 useEffect(()=>{load();},[]); // initial full-range report; filter changes apply when clicking query
 const summary=report?.summary||{},cards=[{label:"工单总数",value:summary.total,icon:ClipboardList},{label:"审核完成",value:summary.completed,icon:CheckCircle2},{label:"待审核",value:summary.awaiting_review,icon:Clock3},{label:"响应 SLA 违约",value:summary.response_breached,icon:AlertTriangle},{label:"解决 SLA 违约",value:summary.resolution_breached,icon:BarChart3},{label:"SLA 已暂停",value:summary.sla_paused,icon:Clock3}];
 const pct=Number(summary.completed||0)>0?Math.round(Number(summary.resolution_sla_met||0)/Number(summary.completed)*100):null;
 return <PageFrame kind="analytics" label="工单运营与 SLA 统计"><PageHeading eyebrow="TICKETS / ANALYTICS" title="工单运营与 SLA 统计" description="按日期、角色分组、人员标签、工单类型筛选，分析任务完成、违约、超时与人员负载。" actions={<button className="btn btn-primary" onClick={load} disabled={busy}><RefreshCcw size={14}/> {busy?"统计中":"查询统计"}</button>}/>
 <div className="table-toolbar"><div className="filters" role="group" aria-label="统计筛选"><label className="small">从 <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label className="small">至 <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
 <select className="filter-select" aria-label="执行人员分组" value={group} onChange={e=>setGroup(e.target.value)}><option value="">全部分组</option>{groups.map(x=><option key={String(x.id)}>{String(x.name)}</option>)}</select>
 <select className="filter-select" aria-label="执行人员标签" value={tag} onChange={e=>setTag(e.target.value)}><option value="">全部标签</option>{tags.map(x=><option value={String(x.id)} key={String(x.id)}>{String(x.name)}</option>)}</select>
 <select className="filter-select" aria-label="工单类型" value={type} onChange={e=>setType(e.target.value)}><option value="">全部工单类型</option>{["PUBLISH","OFFICIAL_COMMENT","CONTACT_AUTHOR","CONTACT_ASSISTANT","FOLLOWUP","SERVICE_TICKET"].map(x=><option value={x} key={x}>{display(x,typeMap)}</option>)}</select>
 <select className="filter-select" aria-label="工单状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option>{["PENDING","SUBMITTED","REWORK","COMPLETED","STOPPED","CANCELLED","PAUSED"].map(x=><option value={x} key={x}>{display(x)}</option>)}</select></div></div>
 <Feedback error={error}/>{error&&report&&<p className="muted small" role="status">保留上一次成功查询的结果。</p>}
 {busy&&<p className="muted" role="status">正在读取工单统计…</p>}
 <div className="kpi-grid" aria-label="工单汇总指标" aria-busy={busy} style={{gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))"}}>{cards.map(card=><div className="kpi-card" key={card.label}><div className="kpi-top"><small>{card.label}</small><card.icon size={18}/></div><div className="kpi-value">{String(card.value??"—")}</div></div>)}</div>
 <div className="info-note" style={{margin:"15px 0"}}>已审核完成工单的解决 SLA 达标率：<b>{pct===null?"暂无已完成工单":pct+"%"}</b>。统计时间按 UTC 创建时间筛选。违约与业务截止超时分开计算。</div>
 {report&&<><div className="data-grid">
 <section className="panel" aria-labelledby="report-groups"><div className="panel-head"><div><h2 className="panel-title" id="report-groups">分组完成情况</h2><div className="panel-subtitle">按任务当前执行人所属分组统计</div></div></div><div className="panel-body">{report.by_group.length===0&&<p className="muted">没有符合筛选条件的分组工单。</p>}{report.by_group.map(x=><div className="progress-row" key={String(x.dimension)}><span className="progress-name">{String(x.dimension)}</span><div className="progress-bar" aria-hidden="true"><div className="progress-fill" style={{width:`${Number(x.total)?Number(x.completed)/Number(x.total)*100:0}%`}}/></div><span className="progress-count">{String(x.completed)}/{String(x.total)}</span></div>)}</div></section>
 <section className="panel" aria-labelledby="report-types"><div className="panel-head"><h2 className="panel-title" id="report-types">类型分布</h2></div><div className="panel-body">{report.by_type.length===0&&<p className="muted">没有符合筛选条件的工单类型。</p>}{report.by_type.map(x=><div className="progress-row" key={String(x.dimension)}><span className="progress-name">{display(x.dimension,typeMap)}</span><div className="progress-bar" aria-hidden="true"><div className="progress-fill mint" style={{width:`${Number(summary.total)?Number(x.total)/Number(summary.total)*100:0}%`}}/></div><span className="progress-count">{String(x.total)}</span></div>)}</div></section></div>
 <h2 className="section-label">执行人员绩效 / SLA</h2><Table head={["执行人","分组","总量","审核完成","解决 SLA 违约"]} rows={report.by_assignee.map(x=>[<b key="name">{String(x.name)}</b>,String(x.group_name),String(x.total),String(x.completed),String(x.sla_breached)])}/>
 <h2 className="section-label">最近 60 个有工单的日期</h2><Table head={["日期","新增工单","已完成（当前状态）"]} rows={report.daily.map(x=>[String(x.day),String(x.created),String(x.completed)])}/>
 </>}
 </PageFrame>;
}
