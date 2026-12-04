"use client";

import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import {ArrowUpRight,BarChart3,ContactRound,RefreshCcw} from "lucide-react";
import {api,display,formatDate,type RecordRow} from "@/lib/api";
import {PageFrame,SummaryBand} from "@/components/DesignSystem";
import {Feedback,PageHeading} from "@/components/Ui";
import styles from "./board.module.css";

type Dashboard={customers:number;total_tasks:number;completed:number;paused:number;stopped:number;cancelled:number;open_sla_overdue:number;board:RecordRow[]};
const columns=[["PENDING","待处理"],["REWORK","需返工"],["SUBMITTED","待审核"],["COMPLETED","已完成"]] as const;

export default function Overview(){
  const [data,setData]=useState<Dashboard|null>(null), [loading,setLoading]=useState(true), [error,setError]=useState("");
  const [scope,setScope]=useState("customers");
  const latest=useRef(0);
  async function load(){
    const version=++latest.current;
    setLoading(true);setError("");
    try{const next=await api<Dashboard>(scope==="customers"?"dashboard?scope=customers":"dashboard");if(version===latest.current)setData(next);}
    catch(e){if(version===latest.current)setError((e as Error).message);}
    finally{if(version===latest.current)setLoading(false);}
  }
  useEffect(()=>{void load();return()=>{latest.current++;};},[scope]);
  return <PageFrame kind="analytics" label="客户工单看板">
    <PageHeading title="客户与工单看板" description="查看企微客户、当前待办和超过 SLA 时限的未完成工单。" actions={
      <div className="inline-actions">
        <button className="btn" onClick={load} disabled={loading}><RefreshCcw size={15}/>刷新</button>
        <Link className="btn btn-primary" href="/admin/customers"><ContactRound size={16}/>从客户派单</Link>
      </div>}/>
    <Feedback error={error}/>
    <label>统计范围　<select className="filter-select" aria-label="看板统计范围" value={scope} onChange={e=>{setData(null);setScope(e.target.value);}}>
      <option value="customers">客户工单</option><option value="all">全部工单</option>
    </select></label>
    <SummaryBand items={[
      {label:"客户档案",value:data?.customers??"—"},
      {label:"全部工单",value:data?.total_tasks??"—"},
      {label:"未结工单 SLA 超时",value:data?<Link className="link-blue" aria-label={"查看 "+data.open_sla_overdue+" 张未结 SLA 超时工单"}
        href={"/admin/tasks?sla=OPEN_BREACHED"+(scope==="customers"?"&scope=customers":"")}>{data.open_sla_overdue}</Link>:"—"},
      {label:"审核已完成",value:data?.completed??"—"},
    ]}/>
    <div className="panel-head"><h2 className="panel-title">工单进度</h2>
      <Link className="btn btn-sm" href={scope==="customers"?"/admin/reports?scope=customers":"/admin/reports"}><BarChart3 size={15}/>统计分析</Link></div>
    <div className={styles.board} aria-busy={loading}>
      {columns.map(([status,label])=>{
        const cards=data?.board.filter(t=>t.status===status)??[];
        return <section key={status} className={styles.column} data-status={status} aria-label={label+"工单"}>
          <h3 className={styles.columnTitle}><Link href={"/admin/tasks?status="+status+(scope==="customers"?"&scope=customers":"")}>
            {label}<span>{data?Number(cards[0]?.column_total??0):"—"}</span><ArrowUpRight size={15}/>
          </Link></h3>
          {cards.map(row=><Link className={styles.card} key={String(row.id)} href={"/admin/tasks?task="+row.id}>
            <small>{String(row.task_no)}{row.priority!=="NORMAL"&&" · "+display(row.priority)}</small>
            <strong>{String(row.title)}</strong>
            {Boolean(row.customer_name)&&<span>客户 · {String(row.customer_name)}</span>}
            <span>{String(row.assignee_name)} · {formatDate(row.due_at)} 截止</span>
          </Link>)}
          {!cards.length&&<p className={styles.empty}>{loading?"正在读取…":data?"暂无该状态工单":"暂未取得数据"}</p>}
        </section>;
      })}
    </div>
    {data&&(data.paused+data.stopped+data.cancelled)>0&&<div className={styles.other} aria-label="暂停及关闭的工单">
      {([["PAUSED","已暂停",data.paused],["STOPPED","已终止",data.stopped],["CANCELLED","已取消",data.cancelled]] as const)
        .filter(([, ,count])=>count>0).map(([status,label,count])=><Link key={status} className="link-blue"
          href={"/admin/tasks?status="+status+(scope==="customers"?"&scope=customers":"")}>{label} {count}</Link>)}
    </div>}
    <nav aria-label="客户业务入口" className={styles.shortcuts}>
      <Link className="btn" href="/admin/people">企微组织架构</Link>
      <Link className="btn" href="/admin/kf">回复客服来信</Link>
      <Link className="btn" href="/admin/comments">从评论定位客户</Link>
      <Link className="btn" href="/admin/sla">配置 SLA 提醒</Link>
    </nav>
  </PageFrame>;
}
