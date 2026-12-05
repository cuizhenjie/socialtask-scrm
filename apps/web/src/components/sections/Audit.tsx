"use client";
import {useState} from "react";
import {RefreshCcw} from "lucide-react";
import {useRows} from "@/lib/hooks";
import {PageHeading,Empty,Table,DateCell} from "@/components/Ui";
import {PageFrame} from "@/components/DesignSystem";
// 未收录的对象类型与操作按原始代码显示：新增审计事件不会因此报错，只是暂时没有中文名称。
const entityMap:{[key:string]:string}={
 task:"任务",content:"内容包",attachment:"附件",publish_batch:"发布批次",person:"人员",people_group:"分组",tag:"标签",ticket_template:"工单模板",sla_policy:"SLA 策略",wecom_message:"企微消息",comment:"评论",work:"作品",user:"账号",notification:"通知",settings:"系统设置",customer:"客户",
 customer_segment:"客户分组",customer_tag:"客户标签",customer_ticket_batch:"客户工单派发批次",ticket_batch:"工单批次",contact_round:"联系轮次",content_import:"内容导入",kf_message:"微信客服消息",kf_sync:"微信客服同步",social_account:"平台账号",wecom_directory:"企微通讯录",wecom_app_settings:"企微应用设置",wecom_broadcast:"企业微信内部群发",llm_profile:"大模型配置",
};
const actionMap:{[key:string]:string}={
 CREATE:"创建",UPDATE:"更新",REVIEW:"审核",UPLOAD:"上传",PRIORITY_CHANGE:"调整优先级",TRANSFER:"转派",CANCEL:"取消",DELETE:"删除",LOGIN:"登录",BIND:"绑定",RETRY:"重试",APPROVE:"通过",REJECT:"驳回",PAUSE:"暂停",RESUME:"恢复",
 SUBMIT:"提交结果",MERGE:"合并客户",CLASSIFY:"分组打标",CONTACT_PERMISSION:"联系授权",DO_NOT_CONTACT:"停止联系",RESPONDED:"客户已回复",REFUSED:"客户已拒绝联系",CHANNEL_PROFILE:"更新渠道画像",VERIFY_IDENTITY:"核验身份",CUSTOMER_REDISPATCH:"客户重新派单",AUTO_STOP:"自动终止",AUTO_FOLLOWUP:"自动生成回访",
 LINK_CUSTOMER:"关联客户",RECORD_REAL_COMMENT:"登记真实评论",REVIEW_PUBLISH_CLAIM:"核验发布归属",ADOPT_PUBLISH_WORK:"采纳为发布作品",IMPORT_PAGE:"导入页面",SYNC:"同步",SYNC_PAGE:"同步会话页",SET_TAGS:"设置人员标签",PROVISION:"开通登录",BIND_BOT_ADMIN:"绑定机器人管理员",CONFIRM_WECOM_CORP:"确认所属企业",
 QUEUE:"排队下发",SEND_CLAIM:"认领发送",SEND_RESULT:"发送结果",BOT_QUEUE:"机器人排队",REPLY:"客服回复",DOWNLOAD_DENIED:"拒绝下载",BATCH_CREATE:"批量建单",BULK_IMPORT:"批量导入",MEDIA_DOWNLOAD:"下载素材",REBIND:"换绑平台账号",SANITIZED_TEMPLATE_REVIEW:"脱敏模板复核",
 SLA_CHANGED:"调整 SLA",SLA_PAUSE:"暂停计时",SLA_RESUME:"恢复计时",SLA_RESPONSE_WARNING:"响应即将超时",SLA_RESPONSE_BREACH:"响应超时",SLA_RESOLUTION_WARNING:"解决即将超时",SLA_RESOLUTION_BREACH:"解决超时",
};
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
