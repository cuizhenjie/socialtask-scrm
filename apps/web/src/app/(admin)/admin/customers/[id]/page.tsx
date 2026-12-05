"use client";
import {CustomerContactPermission,CustomerProfiles,askIdentityVerification} from "@/components/CustomerProfiles";
import {useCallback,useEffect,useState} from "react";
import {useParams} from "next/navigation";
import Link from "next/link";
import {ArrowLeft,RefreshCcw,ShieldOff,UserRoundCheck} from "lucide-react";
import {PageFrame} from "@/components/DesignSystem";
import {PageHeading,Feedback,Status,DateCell,Empty,Table} from "@/components/Ui";
import {api,jsonPost,display,typeMap,type RecordRow} from "@/lib/api";
import {useAction} from "@/lib/hooks";
export default function CustomerDetailPage(){
 const params=useParams<{id:string}>();const id=String(params.id);
 const[customer,setCustomer]=useState<RecordRow|null>(null);const[error,setError]=useState("");const[loading,setLoading]=useState(true);
 const action=useAction();
 const load=useCallback(async()=>{setLoading(true);setError("");try{setCustomer(await api<RecordRow>(`customers/${id}`));}catch(e){setError((e as Error).message);}finally{setLoading(false);}},[id]);
 useEffect(()=>{void load();},[load]);
 async function verify(){if(!customer)return;const basis=askIdentityVerification(customer);if(basis===null)return;const res=await action.run(()=>jsonPost(`customers/${id}/verify-identity`,{identityStatus:"VERIFIED",reason:basis}),"客户身份已核验");if(res)setCustomer(res as RecordRow);}
 async function stopContact(){if(!customer||!confirm(`确认停止联系 ${customer.nickname}？`))return;const reason=prompt("请输入明确停止联系原因");if(!reason)return;const res=await action.run(()=>jsonPost(`customers/${id}/do-not-contact`,{reason}),"停止联系成功");if(res)setCustomer(res as RecordRow);}
 const identities=(customer?.identities as RecordRow[])||[];const sources=(customer?.sources as RecordRow[])||[];const attempts=(customer?.attempts as RecordRow[])||[];const rounds=(customer?.contact_rounds as RecordRow[])||[];const timeline=(customer?.timeline as RecordRow[])||[];const merged=(customer?.merged_from as RecordRow[])||[];
 return <PageFrame kind="table" label="客户完整档案"><PageHeading eyebrow="CUSTOMER 360" title={customer?`客户档案 · ${String(customer.nickname)}`:"客户档案"} description="查看企微跟进成员、渠道画像和客户关联工单。" actions={<div className="inline-actions" style={{margin:0}}><Link className="btn" href="/admin/customers"><ArrowLeft size={15}/> 返回列表</Link><button className="btn" onClick={load}><RefreshCcw size={15}/> 刷新</button></div>}/>
 <Feedback error={error||action.error} message={action.message}/>
 {loading?<p className="muted" role="status">加载中…</p>:!customer?<Empty message="客户不存在或无权访问。"/>:<>
 <div className="detail-list">{[["客户编号",customer.customer_no],["昵称",customer.nickname],["身份核验",display(customer.identity_status)],["客户状态",display(customer.status)],["当前归属",(customer.owner as RecordRow|undefined)?.name||"未分配"],["联系许可",customer.contact_allowed?"已登记":"未登记"],["禁止联系",customer.do_not_contact?"是":"否"],["联系依据",customer.consent_basis||"—"]].map(([label,value])=><div className="detail-field" key={String(label)}><label>{String(label)}</label><strong>{String(value??"—")}</strong></div>)}</div>
 <div className="inline-actions">{customer.status!=="MERGED"&&<><Link className="btn btn-primary" href={`/admin/tasks?customerId=${customer.id}`}>给客户派工单</Link><Link className="btn" href={`/admin/comments?customerId=${customer.id}`}>定位客户评论</Link>{customer.can_manage_kf===true&&<Link className="btn" href={`/admin/kf?customerId=${customer.id}`}>微信客服会话</Link>}</>}<CustomerContactPermission customer={customer} onChange={setCustomer}/>{customer.identity_status!=="VERIFIED"&&<button className="btn" onClick={verify}><UserRoundCheck size={14}/> 核验身份</button>}<button className="btn btn-danger" onClick={stopContact}><ShieldOff size={14}/> 停止联系</button></div>
 <CustomerProfiles customer={customer} onChange={setCustomer}/>
 <h3 className="section-label">身份标识</h3>{identities.length===0?<p className="muted">尚未录入 UID 或主页</p>:<Table head={["类型","是否核验","核验来源","时间"]} rows={identities.map(i=>[display(i.identity_kind),i.verified?"已核验":"待核验",i.verification_source?display(i.verification_source):"—",<DateCell key="d" value={i.verified_at}/>])}/>}
 <h3 className="section-label">来源作品与评论</h3>{sources.length===0?<p className="muted">暂无作品来源</p>:<Table head={["作品","评论","来源链接"]} rows={sources.map(s=>[`W${String(s.work_id)}`,s.comment_id?`C${String(s.comment_id)}`:"未关联",<a key="l" className="link-blue" href={String(s.work_url)} target="_blank" rel="noopener noreferrer">查看来源</a>])}/>}
 <h3 className="section-label">联系轮次</h3>{rounds.length===0?<p className="muted">暂无联系轮次</p>:<Table head={["轮次","类型","可回访日期","状态","创建时间"]} rows={rounds.map(r=>[String(r.round_no),display(String(r.round_type||"")),r.eligibility_date?String(r.eligibility_date):"—",<Status key="s" value={r.status}/>,<DateCell key="d" value={r.created_at}/>])}/>}
 <h3 className="section-label">联系证据（按次留存）</h3>{attempts.length===0?<p className="muted">暂无提交证据</p>:<Table head={["次数","执行人","回复状态","说明","附件","时间"]} rows={attempts.map(a=>[String(a.attempt_no),String(a.person_name||a.person_id),display(a.reply_status),String(a.note||"—"),<a key="f" className="link-blue" href={`/api/proxy/attachments/${String(a.attachment_id)}`} target="_blank" rel="noopener noreferrer">截图 #{String(a.attachment_id)}</a>,<DateCell key="d" value={a.created_at}/>])}/>}
 <h3 className="section-label">任务时间线</h3>{timeline.length===0?<p className="muted">暂未创建联系任务</p>:<Table head={["任务号","类型","状态","执行人","创建时间"]} rows={timeline.map(t=>[<span key="n" className="code">{String(t.task_no)}</span>,display(t.type,typeMap),<Status key="s" value={t.status}/>,String(t.assignee_name),<DateCell key="d" value={t.created_at}/>])}/>}
 {merged.length>0&&<><h3 className="section-label">已合并到此档案</h3><Table head={["客户编号","昵称","状态"]} rows={merged.map(m=>[String(m.customer_no),String(m.nickname),<Status key="s" value={m.status}/>])}/></>}
 </>}
 </PageFrame>;
}
