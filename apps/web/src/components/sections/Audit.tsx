"use client";
import {useState} from "react";
import {RefreshCcw} from "lucide-react";
import {useRows} from "@/lib/hooks";
import {PageHeading,Empty,Table,DateCell} from "@/components/Ui";
import {PageFrame} from "@/components/DesignSystem";
const entityMap:{[key:string]:string}={task:"任务",content:"内容包",attachment:"附件",publish_batch:"发布批次",person:"人员",people_group:"分组",tag:"标签",ticket_template:"工单模板",sla_policy:"SLA 策略",wecom_message:"企微消息",comment:"评论",work:"作品",user:"账号",notification:"通知",settings:"系统设置",customer:"客户"};
const actionMap:{[key:string]:string}={CREATE:"创建",UPDATE:"更新",REVIEW:"审核",UPLOAD:"上传",PRIORITY_CHANGE:"调整优先级",TRANSFER:"转派",CANCEL:"取消",DELETE:"删除",LOGIN:"登录",BIND:"绑定",RETRY:"重试",APPROVE:"通过",REJECT:"驳回",PAUSE:"暂停",RESUME:"恢复"};
export default function Audit(){
 const [search,setSearch]=useState("");const [listFilter,setListFilter]=useState("");
 const{rows,error,loading,reload}=useRows("audit-logs");
 const query=search.trim().toLocaleLowerCase();
 const visible=rows.filter(row=>(!listFilter||String(row.entity??"")===listFilter)&&(!query||[row.id,row.entity,row.entity_id,row.action,row.actor_user_id,row.actor_name,entityMap[String(row.entity)],actionMap[String(row.action)]].some(value=>String(value??"").toLocaleLowerCase().includes(query))));
 return <><PageHeading eyebrow="SECURITY & TRACEABILITY" title="系统审计日志" description="关键业务操作独立留痕，包括下发、审核、转派、联系许可和停止联系。" actions={<button className="btn" onClick={reload}><RefreshCcw size={15}/> 刷新</button>}/>
 <PageFrame kind="table" label="审计记录">
  <div className="table-toolbar"><div className="filters">
   <input type="search" className="filter-input" aria-label="搜索审计记录" placeholder="操作、业务对象、业务 ID 或操作者" value={search} onChange={e=>setSearch(e.target.value)}/>
   <select className="filter-select" aria-label="对象类型" value={listFilter} onChange={e=>setListFilter(e.target.value)}><option value="">全部对象类型</option>{[...new Set(rows.map(row=>String(row.entity??"")).filter(Boolean))].sort().map(value=><option key={value} value={value}>{entityMap[value]||value}</option>)}</select>
   {(search||listFilter)&&<button type="button" className="btn btn-sm" onClick={()=>{setSearch("");setListFilter("");}}>清除筛选</button>}
  </div></div>
  {error&&<div className="form-alert error" role="alert">{error}</div>}
  <div aria-busy={loading}>
   {loading?<p className="muted" role="status">正在载入审计记录…</p>:!error&&<>
    <p className="muted small" role="status">显示 {visible.length} / {rows.length} 条已载入记录</p>
    {visible.length===0?<Empty message={query||listFilter?"没有符合当前筛选的记录。":"暂无可见的审计记录。"}/>:<Table head={["编号","对象类型","业务 ID","操作","操作用户","记录时间"]} rows={visible.map(a=>[
 <span className="code" key="id">{String(a.id)}</span>,<span key="entity">{entityMap[String(a.entity)]||String(a.entity)}</span>,<span key="biz" className="muted">{String(a.entity_id)}</span>,<span key="action">{actionMap[String(a.action)]||String(a.action)}</span>,String(a.actor_name||"系统任务"),<DateCell value={a.created_at} key="date"/>
 ])}/>}
   </>}
  </div>
 </PageFrame>
 </>;
}
