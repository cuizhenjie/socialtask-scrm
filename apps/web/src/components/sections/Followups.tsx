"use client";
import {useState} from "react";
import styles from "@/components/Directory.module.css";
import {RefreshCcw,ExternalLink,Search} from "lucide-react";
import {PageFrame,SummaryBand} from "@/components/DesignSystem";
import {PageHeading,Feedback,Table,Status,Empty} from "@/components/Ui";
import {useRows} from "@/lib/hooks";
import {display} from "@/lib/api";
export default function Followups(){
 const[filter,setFilter]=useState("");const[state,setState]=useState("");
 const params=new URLSearchParams();if(filter)params.set("q",filter);if(state)params.set("state",state);
 const{rows,loading,error,reload}=useRows("customers/followups"+(params.size?"?"+params.toString():""),filter);
 const ready=!loading&&!error;
 const isFiltered=Boolean(filter||state);
 const active=rows.filter(r=>["PENDING","REWORK"].includes(String(r.task_status))).length;
 const done=rows.filter(r=>String(r.task_status)==="COMPLETED").length;
 return <div className={styles.controls}><PageFrame kind="table" label="回访工作台"><PageHeading eyebrow="FOLLOW-UP DESK" title="次日回访工作台" description="聚合次日回访轮次、执行人、可回访日期与最近一次联系结果；联系证据按次留存。" actions={<button className="btn" disabled={loading} onClick={reload}><RefreshCcw size={15}/> 刷新</button>}/>
 <SummaryBand items={[{label:"回访客户",value:ready?rows.length:"—"},{label:"待回访",value:ready?active:"—"},{label:"已完成",value:ready?done:"—"}]}/>
 <div className={styles.results}>
 <div className={`table-toolbar ${styles.toolbar}`}><div className={`filters ${styles.filters}`} role="group" aria-label="回访筛选">
 <div className="search-inline"><Search size={16}/><input aria-label="搜索回访客户" placeholder="搜索客户编号或昵称" value={filter} onChange={e=>setFilter(e.target.value)}/></div>
 <select className="filter-select" aria-label="回访状态" value={state} onChange={e=>setState(e.target.value)}><option value="">全部回访</option><option value="PENDING">待回访</option><option value="SUBMITTED">待审核</option><option value="DONE">已完成</option><option value="BLOCKED">已拒绝/已回复</option></select>
 {isFiltered&&<button type="button" className="btn-link" onClick={()=>{setFilter("");setState("");}}>清除筛选</button>}
 </div></div>
 {loading?<p className={styles.pending} role="status">正在查询回访…</p>:error?<Feedback error={error}/>:rows.length===0?<Empty message={isFiltered?"没有符合当前筛选的回访客户。":"暂无次日回访轮次。首轮联系完成且双方均未回复后，系统会自动创建回访任务。"}/>:<Table head={["客户","身份核验","可回访日期","执行人","任务状态","最近回复","证据次数","操作"]} rows={rows.map(r=>[
 <span key="c"><b>{String(r.nickname)}</b><br/><span className="code">{String(r.customer_no)}</span></span>,
 display(String(r.identity_status||"")),
 r.eligibility_date?String(r.eligibility_date):"—",
 String(r.assignee_name||"未分配"),
 <Status value={r.task_status||r.round_status} key="s"/>,
 r.latest_reply?display(String(r.latest_reply)):"—",
 String(r.attempt_count||0),
 <span key="a" className="inline-actions" style={{margin:0}}><a className="btn btn-sm" href={`/admin/customers/${String(r.id)}`}>客户档案</a>{Boolean(r.task_id)&&<a className="btn btn-sm" href={`/admin/tasks?task=${String(r.task_id)}`}><ExternalLink size={13}/> 任务</a>}</span>
 ])}/>}
 </div>
 {ready&&rows.length>0&&<p className="muted small">共 {rows.length} 个回访客户，按可回访日期升序排列。</p>}
 </PageFrame></div>;
}
