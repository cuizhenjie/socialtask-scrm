"use client";
import {RefreshCcw} from "lucide-react";
import {useRows} from "@/lib/hooks";
import {PageHeading,Table,DateCell} from "@/components/Ui";
const entityMap:{[key:string]:string}={task:"任务",content:"内容包",attachment:"附件",publish_batch:"发布批次",person:"人员",people_group:"分组",tag:"标签",ticket_template:"工单模板",sla_policy:"SLA 策略",wecom_message:"企微消息",comment:"评论",work:"作品",user:"账号",notification:"通知",settings:"系统设置",customer:"客户"};
const actionMap:{[key:string]:string}={CREATE:"创建",UPDATE:"更新",REVIEW:"审核",UPLOAD:"上传",PRIORITY_CHANGE:"调整优先级",TRANSFER:"转派",CANCEL:"取消",DELETE:"删除",LOGIN:"登录",BIND:"绑定",RETRY:"重试",APPROVE:"通过",REJECT:"驳回",PAUSE:"暂停",RESUME:"恢复"};
export default function Audit(){
 const{rows,error,loading,reload}=useRows("audit-logs");
 return <><PageHeading eyebrow="SECURITY & TRACEABILITY" title="系统审计日志" description="关键业务操作独立留痕，包括下发、审核、转派、联系许可和停止联系。" actions={<button className="btn" onClick={reload}><RefreshCcw size={15}/> 刷新</button>}/>
 {error&&<div className="form-alert error">{error}</div>}{loading?<p className="muted">正在载入…</p>:<Table head={["编号","对象类型","业务 ID","操作","操作用户","记录时间"]} rows={rows.map(a=>[
 <span className="code" key="id">{String(a.id)}</span>,<span key="entity">{entityMap[String(a.entity)]||String(a.entity)}</span>,<span key="biz" className="muted">{String(a.entity_id)}</span>,<span key="action">{actionMap[String(a.action)]||String(a.action)}</span>,String(a.actor_name||"系统任务"),<DateCell value={a.created_at} key="date"/>
 ])}/>}
 </>;
}
