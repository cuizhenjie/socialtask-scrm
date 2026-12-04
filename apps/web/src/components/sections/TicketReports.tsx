"use client";
import {customerDeliveryLabel} from "@/lib/customer-delivery-labels";
import {PageFrame} from "@/components/DesignSystem";
import {useEffect,useRef,useState} from "react";
import {BarChart3,RefreshCcw,Clock3,AlertTriangle,CheckCircle2,ClipboardList,Download,Timer,AlertCircle,Percent} from "lucide-react";
import {api,display,typeMap,type RecordRow} from "@/lib/api";
import {Feedback,PageHeading,Table} from "@/components/Ui";
type CrmFunnel={batches:number,works:number,verified_works:number,comments:number,customers_total:number,customers_contact_allowed:number,customers_responded:number,customers_refused:number,customers_followup:number,by_customer_segment?:RecordRow[]};
type TicketReport={by_customer_delivery?:RecordRow[],summary:RecordRow,by_status:RecordRow[],by_type:RecordRow[],by_group:RecordRow[],by_priority:RecordRow[],by_tag?:RecordRow[],by_assignee:RecordRow[],daily:RecordRow[],crm_funnel?:CrmFunnel};
function safeCsvCell(value: unknown): string {
 const raw = String(value ?? "");
 const sanitized = /^[=+\-@\t\r]/.test(raw) ? `' ${raw}` : raw;
 return `"${sanitized.replace(/"/g, '""')}"`;
}
function csvLine(cells: unknown[]): string {
 return cells.map(safeCsvCell).join(",");
}
export default function TicketReports(){
 const[from,setFrom]=useState(""),[to,setTo]=useState(""),[group,setGroup]=useState(""),[tag,setTag]=useState(""),[type,setType]=useState(""),[status,setStatus]=useState(""),[priority,setPriority]=useState("");
 const loadVersion=useRef(0);
 const[scope,setScope]=useState("");
 const[groups,setGroups]=useState<RecordRow[]>([]),[tags,setTags]=useState<RecordRow[]>([]);
 const[report,setReport]=useState<TicketReport|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{api<RecordRow[]>("people/groups").then(setGroups).catch(()=>{});api<RecordRow[]>("people/tags").then(setTags).catch(()=>{});},[]);
 function load(chosenScope=scope){const params=new URLSearchParams();if(chosenScope)params.set("scope",chosenScope);if(from)params.set("from",from);if(to)params.set("to",to);if(group)params.set("group",group);if(tag)params.set("tagId",tag);if(type)params.set("type",type);if(status)params.set("status",status);if(priority)params.set("priority",priority);
  const version=++loadVersion.current;
  setBusy(true);setError("");api<TicketReport>("reports/tickets"+(params.size?"?"+params.toString():""))
   .then(data=>{if(version===loadVersion.current)setReport(data);})
   .catch(e=>{if(version===loadVersion.current)setError(e.message);})
   .finally(()=>{if(version===loadVersion.current)setBusy(false);});}
 useEffect(()=>{const linked=new URLSearchParams(window.location.search).get("scope")==="customers"?"customers":"";setScope(linked);load(linked);},[]); // initial full-range report; filter changes apply when clicking query
 const summary=report?.summary||{};
 const completed=Number(summary.completed??0);
 const resolutionRate=completed>0?`${Math.round(100*Number(summary.resolution_sla_met??0)/completed)}%`:null;
 const cards=[
  {label:"工单总数",value:summary.total,icon:ClipboardList},
  {label:"审核完成",value:summary.completed,icon:CheckCircle2},
  {label:"待审核",value:summary.awaiting_review,icon:Clock3},
  {label:"响应 SLA 违约",value:summary.response_breached,icon:AlertTriangle},
  {label:"解决 SLA 违约",value:summary.resolution_breached,icon:BarChart3},
  {label:"解决 SLA 达标率",value:resolutionRate,icon:Percent},
  {label:"截止已逾期",value:summary.deadline_overdue,icon:AlertCircle},
  {label:"平均解决耗时",value:summary.avg_resolution_minutes!=null?`${summary.avg_resolution_minutes} 分钟`:"—",icon:Timer},
  {label:"SLA 已暂停",value:summary.sla_paused,icon:Clock3},
 ];
 const funnel=report?.crm_funnel;
 function exportCsv(){
  if(!report)return;
  const lines:string[]=[csvLine(["模块","维度/日期","总量/新增","完成","SLA违约/备注"])];
  lines.push(csvLine(["工单汇总",scope==="customers"?"客户工单":"全部工单",summary.total??0,summary.completed??0,`响应违约:${summary.response_breached??0} 解决违约:${summary.resolution_breached??0} 逾期:${summary.deadline_overdue??0}`]));
  for(const x of report.by_customer_delivery||[])lines.push(csvLine(["企微客户投递",customerDeliveryLabel(x.dimension),x.total,x.completed,"审核完成"]));
  for(const x of report.by_group)lines.push(csvLine(["分组维度",x.dimension??"未分组",x.total,x.completed,x.sla_breached]));
  for(const x of report.by_tag||[])lines.push(csvLine(["人员标签",x.dimension,x.total,x.completed,x.sla_breached]));
  for(const x of report.by_priority)lines.push(csvLine(["优先级",display(x.dimension),x.total,x.completed,x.sla_breached]));
  for(const x of report.by_type)lines.push(csvLine(["工单类型",display(x.dimension,typeMap),x.total,x.completed,x.sla_breached]));
  for(const x of report.by_assignee)lines.push(csvLine(["执行人",`${x.name}(${x.group_name})`,x.total,x.completed,x.sla_breached]));
  for(const x of report.daily)lines.push(csvLine(["每日趋势(北京时间)",x.day,x.created,x.completed,""]));
  if(funnel){
   lines.push(csvLine(["CRM漏斗","录入作品",funnel.works,funnel.verified_works,"已完成核验"]));
   lines.push(csvLine(["CRM漏斗","评论记录",funnel.comments,"",""]));
   lines.push(csvLine(["CRM漏斗","建档客户",funnel.customers_total,funnel.customers_contact_allowed,`已回复:${funnel.customers_responded} 待回访:${funnel.customers_followup} 拒绝:${funnel.customers_refused}`]));
  }
  const blob=new Blob(["\uFEFF"+lines.join("\r\n")],{type:"text/csv;charset=utf-8;"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download=`socialtask-report-${new Date().toISOString().slice(0,10)}.csv`;a.click();
  URL.revokeObjectURL(url);
 }
 return <PageFrame kind="analytics" label="工单运营与 SLA 统计"><PageHeading eyebrow="TICKETS / ANALYTICS" title="工单运营与 SLA 统计" description="按日期、角色分组、人员标签、优先级与工单类型筛选，分析任务完成、违约、超时、人员负载与 CRM 转化漏斗。" actions={<div className="inline-actions" style={{margin:0}}><button type="button" className="btn" onClick={exportCsv} disabled={!report}><Download size={14}/> 导出 CSV</button><button className="btn btn-primary" onClick={()=>load()} disabled={busy}><RefreshCcw size={14}/> {busy?"统计中":"查询统计"}</button></div>}/>
 <div className="table-toolbar"><div className="filters" role="group" aria-label="统计筛选"><label className="small">从 <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label className="small">至 <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
 <select className="filter-select" aria-label="执行人员分组" value={group} onChange={e=>setGroup(e.target.value)}><option value="">全部分组</option>{groups.map(x=><option key={String(x.id)}>{String(x.name)}</option>)}</select>
 <select className="filter-select" aria-label="执行人员标签" value={tag} onChange={e=>setTag(e.target.value)}><option value="">全部标签</option>{tags.map(x=><option value={String(x.id)} key={String(x.id)}>{String(x.name)}</option>)}</select>
 <select className="filter-select" aria-label="工单类型" value={type} onChange={e=>setType(e.target.value)}><option value="">全部工单类型</option>{["PUBLISH","OFFICIAL_COMMENT","CONTACT_AUTHOR","CONTACT_ASSISTANT","FOLLOWUP","SERVICE_TICKET"].map(x=><option value={x} key={x}>{display(x,typeMap)}</option>)}</select>
 <select className="filter-select" aria-label="工单状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option>{["PENDING","SUBMITTED","REWORK","COMPLETED","STOPPED","CANCELLED","PAUSED"].map(x=><option value={x} key={x}>{display(x)}</option>)}</select>
 <select className="filter-select" aria-label="工单优先级" value={priority} onChange={e=>setPriority(e.target.value)}><option value="">全部优先级</option><option value="NORMAL">普通</option><option value="HIGH">高</option><option value="URGENT">紧急</option></select></div></div>
 <div className="inline-actions"><label>统计范围 <select className="filter-select" aria-label="统计范围" value={scope} onChange={e=>{
  const value=e.target.value;setScope(value);const url=new URL(window.location.href);
  if(value)url.searchParams.set("scope",value);else url.searchParams.delete("scope");
  window.history.replaceState(window.history.state,"",url);load(value);
 }}><option value="">全部工单</option><option value="customers">客户工单</option></select></label></div>
 <Feedback error={error}/>{error&&report&&<p className="muted small" role="status">保留上一次成功查询的结果。</p>}
 {busy&&<p className="muted" role="status">正在读取工单统计…</p>}
 <div className="kpi-grid" aria-label="工单汇总指标" aria-busy={busy} style={{gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))"}}>{cards.map(card=><div className="kpi-card" key={card.label}><div className="kpi-top"><small>{card.label}</small><card.icon size={18}/></div><div className="kpi-value">{String(card.value??"—")}</div></div>)}</div>
 {report&&<><h2 className="section-label">企微客户工单投递</h2>
 {(report.by_customer_delivery??[]).length ? <Table head={["企微投递状态","客户工单数","已审核完成"]} rows={(report.by_customer_delivery??[]).map(row=>[customerDeliveryLabel(row.dimension),String(row.total),String(row.completed)])}/> : <p className="muted">所选范围暂无企微客户工单。</p>}
 <div className="data-grid">
 <section className="panel" aria-labelledby="report-groups"><div className="panel-head"><div><h2 className="panel-title" id="report-groups">分组完成情况</h2><div className="panel-subtitle">按任务当前执行人所属分组统计</div></div></div><div className="panel-body">{report.by_group.length===0&&<p className="muted">没有符合筛选条件的分组工单。</p>}{report.by_group.map(x=><div className="progress-row" key={String(x.dimension)}><span className="progress-name">{String(x.dimension)}</span><div className="progress-bar" aria-hidden="true"><div className="progress-fill" style={{width:`${Number(x.total)?Number(x.completed)/Number(x.total)*100:0}%`}}/></div><span className="progress-count">{String(x.completed)}/{String(x.total)}</span></div>)}</div></section>
 <section className="panel" aria-labelledby="report-types"><div className="panel-head"><div><h2 className="panel-title" id="report-types">类型分布</h2></div></div><div className="panel-body">{report.by_type.length===0&&<p className="muted">没有符合筛选条件的工单类型。</p>}{report.by_type.map(x=><div className="progress-row" key={String(x.dimension)}><span className="progress-name">{display(x.dimension,typeMap)}</span><div className="progress-bar" aria-hidden="true"><div className="progress-fill mint" style={{width:`${Number(summary.total)?Number(x.total)/Number(summary.total)*100:0}%`}}/></div><span className="progress-count">{String(x.total)}</span></div>)}</div></section>
 <section className="panel" aria-labelledby="report-priority"><div className="panel-head"><div><h2 className="panel-title" id="report-priority">优先级分布</h2><div className="panel-subtitle">按工单优先级汇总完成与总量</div></div></div><div className="panel-body">{report.by_priority.length===0&&<p className="muted">没有符合筛选条件的优先级数据。</p>}{report.by_priority.map(x=><div className="progress-row" key={String(x.dimension)}><span className="progress-name">{display(x.dimension)}</span><div className="progress-bar" aria-hidden="true"><div className="progress-fill" style={{width:`${Number(summary.total)?Number(x.total)/Number(summary.total)*100:0}%`}}/></div><span className="progress-count">{String(x.completed)}/{String(x.total)}</span></div>)}</div></section>
 <section className="panel" aria-labelledby="report-tags"><div className="panel-head"><div><h2 className="panel-title" id="report-tags">人员标签分布</h2><div className="panel-subtitle">一名成员有多个标签时按各标签分别计次</div></div></div><div className="panel-body">{(report.by_tag||[]).length===0&&<p className="muted">当前工单执行人尚无关联标签。</p>}{(report.by_tag||[]).map(x=><div className="progress-row" key={String(x.tag_id??x.dimension)}><span className="progress-name">{String(x.dimension)}</span><div className="progress-bar" aria-hidden="true"><div className="progress-fill mint" style={{width:`${Number(x.total)?Number(x.completed)/Number(x.total)*100:0}%`}}/></div><span className="progress-count">{String(x.completed)}/{String(x.total)}</span></div>)}</div></section>
 </div>
 {funnel&&<><h2 className="section-label">CRM 业务转化漏斗（同日期筛选范围）</h2>
 <div className="kpi-grid" aria-label="CRM 业务转化漏斗" style={{gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))"}}>
  {[
   ["录入作品",funnel.works],["已核验作品",funnel.verified_works],["评论记录",funnel.comments],
   ["建档客户",funnel.customers_total],["允许联系",funnel.customers_contact_allowed],["客户已回复",funnel.customers_responded],["需继续回访",funnel.customers_followup],["拒绝联系",funnel.customers_refused],
  ].map(([label,val])=><div className="kpi-card" key={String(label)}><div className="kpi-top"><small>{String(label)}</small></div><div className="kpi-value">{String(val??0)}</div></div>)}
 </div>
 {(funnel.by_customer_segment||[]).length>0&&<><h2 className="section-label">客户分群转化分布</h2><Table head={["客户分群","客户总数","允许联系","已回复","待回访","拒绝联系"]} rows={(funnel.by_customer_segment||[]).map(s=>[<b key="seg">{String(s.dimension)}</b>,String(s.total),String(s.contact_allowed),String(s.responded),String(s.followup),String(s.refused)])}/></>}
 </>}
 <h2 className="section-label">执行人员绩效 / SLA</h2><Table head={["执行人","分组","总量","审核完成","解决 SLA 违约"]} rows={report.by_assignee.map(x=>[<b key="name">{String(x.name)}</b>,String(x.group_name),String(x.total),String(x.completed),String(x.sla_breached)])}/>
 <h2 className="section-label">最近 60 个有工单的日期（北京时间）</h2><Table head={["日期","新增工单","已完成（当前状态）"]} rows={report.daily.map(x=>[String(x.day),String(x.created),String(x.completed)])}/>
 </>}
 </PageFrame>;
}
