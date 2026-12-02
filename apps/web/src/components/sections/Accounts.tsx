"use client";
import {useState} from "react";
import {Plus,RefreshCcw,History} from "lucide-react";
import {PageFrame,SummaryBand} from "@/components/DesignSystem";
import {PageHeading,Modal,Field,Feedback,SubmitButton,Status,Table,DateCell,Empty} from "@/components/Ui";
import {useRows,useAction} from "@/lib/hooks";
import {api,jsonPost,jsonPatch,display,type RecordRow} from "@/lib/api";
export default function Accounts(){
 const[filter,setFilter]=useState("");const[status,setStatus]=useState("");
 const{rows,loading,error,reload}=useRows("accounts");const{rows:people}=useRows("people");
 const action=useAction();
 const[show,setShow]=useState<"bind"|"edit"|"history"|null>(null);
 const[edit,setEdit]=useState<RecordRow|null>(null);const[history,setHistory]=useState<RecordRow[]>([]);
 const[personId,setPersonId]=useState("");const[nickname,setNickname]=useState("");const[uid,setUid]=useState("");const[profileUrl,setProfileUrl]=useState("");const[accountStatus,setAccountStatus]=useState("ACTIVE");
 const query=filter.trim().toLowerCase();
 const visible=rows.filter(r=>(!status||String(r.status)===status)&&(!query||[r.person_name,r.person_no,r.nickname,r.external_uid].some(v=>String(v??"").toLowerCase().includes(query))));
 const active=rows.filter(r=>String(r.status)==="ACTIVE").length;const conflicts=rows.filter(r=>String(r.status)==="CONFLICT").length;
 function openEdit(row:RecordRow){action.reset();setEdit(row);setNickname(String(row.nickname||""));setUid(String(row.external_uid||""));setProfileUrl(String(row.profile_url||""));setAccountStatus(String(row.status||"ACTIVE"));setShow("edit");}
 async function openHistory(row:RecordRow){action.reset();setEdit(row);setHistory([]);setShow("history");const data=await action.run(()=>api<RecordRow[]>(`accounts/${row.id}/history`),"");if(data)setHistory(data);}
 async function bind(e:React.FormEvent){e.preventDefault();const res=await action.run(()=>jsonPost(`people/${personId}/accounts`,{nickname,externalUid:uid||null,profileUrl}),"社交账号已绑定");if(res){setShow(null);reload();}}
 async function save(e:React.FormEvent){e.preventDefault();if(!edit)return;const res=await action.run(()=>jsonPatch(`accounts/${edit.id}`,{nickname,externalUid:uid,profileUrl,status:accountStatus}),"账号信息已更新");if(res){setShow(null);reload();}}
 return <PageFrame kind="table" label="社交账号管理"><PageHeading eyebrow="ACCOUNT REGISTRY" title="社交账号管理" description="统一查看人员绑定的抖音账号、启用状态与换号历史；同一平台 UID 只允许一个启用账号。" actions={<div className="inline-actions" style={{margin:0}}><button className="btn" onClick={reload}><RefreshCcw size={15}/> 刷新</button><button className="btn btn-primary" onClick={()=>{action.reset();setPersonId("");setNickname("");setUid("");setProfileUrl("");setShow("bind")}}><Plus size={15}/> 绑定账号</button></div>}/>
 {!loading&&!error&&<SummaryBand items={[{label:"账号总数",value:rows.length},{label:"启用中",value:active},{label:"冲突/待处理",value:conflicts}]}/>}
 <div className="info-note">外部创作者登录与核身路径：管理员先在「人员与账号」建立人员档案并绑定抖音账号（UID/主页），再为其创建登录凭据或绑定企微 UserID；执行人登录后仅能提交分配给本人的任务。</div>
 <div className="table-toolbar"><div className="filters"><input className="filter-input" aria-label="搜索账号" placeholder="搜索人员、昵称或 UID" value={filter} onChange={e=>setFilter(e.target.value)}/>
 <select className="filter-select" aria-label="账号状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option><option value="ACTIVE">启用</option><option value="INACTIVE">停用</option><option value="CONFLICT">冲突</option></select></div></div>
 <Feedback error={error||action.error}/>
 {loading?<p className="muted" role="status">加载中…</p>:visible.length===0?<Empty message="暂无绑定账号。"/>:<Table head={["人员","账号昵称","平台","UID","状态","绑定时间","操作"]} rows={visible.map(a=>[
 <span key="p"><b>{String(a.person_name)}</b><br/><span className="code">{String(a.person_no)} · {display(a.person_type)}</span></span>,
 String(a.nickname),String(a.platform),String(a.external_uid||"—"),<Status key="s" value={a.status}/>,<DateCell key="d" value={a.created_at}/>,
 <span key="a" className="inline-actions" style={{margin:0}}><button className="btn btn-sm" onClick={()=>openEdit(a)}>编辑</button><button className="btn btn-sm" onClick={()=>openHistory(a)}><History size={13}/> 历史</button></span>
 ])}/>}
 {show==="bind"&&<Modal title="绑定社交账号" onClose={()=>setShow(null)}><form onSubmit={bind}>
 <Field label="所属人员"><select required value={personId} onChange={e=>setPersonId(e.target.value)}><option value="">请选择人员</option>{people.map(p=><option key={String(p.id)} value={String(p.id)}>{String(p.person_no)} · {String(p.name)}（{display(p.person_type)}）</option>)}</select></Field>
 <Field label="账号昵称"><input required maxLength={160} value={nickname} onChange={e=>setNickname(e.target.value)}/></Field>
 <Field label="抖音 UID"><input value={uid} onChange={e=>setUid(e.target.value)} placeholder="同一平台 UID 只能有一个启用账号"/></Field>
 <Field label="抖音主页"><input type="url" required value={profileUrl} onChange={e=>setProfileUrl(e.target.value)} placeholder="https://www.douyin.com/user/..."/></Field>
 <Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow(null)}>取消</button><SubmitButton busy={action.busy}>绑定</SubmitButton></div></form></Modal>}
 {show==="edit"&&edit&&<Modal title={`编辑账号 · ${String(edit.nickname)}`} onClose={()=>setShow(null)}><form onSubmit={save}>
 <Field label="账号昵称"><input required maxLength={160} value={nickname} onChange={e=>setNickname(e.target.value)}/></Field>
 <Field label="抖音 UID"><input value={uid} onChange={e=>setUid(e.target.value)}/></Field>
 <Field label="抖音主页"><input type="url" required value={profileUrl} onChange={e=>setProfileUrl(e.target.value)}/></Field>
 <Field label="账号状态"><select value={accountStatus} onChange={e=>setAccountStatus(e.target.value)}><option value="ACTIVE">启用</option><option value="INACTIVE">停用</option><option value="CONFLICT">冲突</option></select></Field>
 <Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow(null)}>取消</button><SubmitButton busy={action.busy}>保存</SubmitButton></div></form></Modal>}
 {show==="history"&&edit&&<Modal title={`换号/变更历史 · ${String(edit.nickname)}`} onClose={()=>setShow(null)}>
 <Feedback error={action.error}/>{history.length===0?<p className="muted">暂无变更记录</p>:<Table head={["动作","变更前","变更后","操作人","时间"]} rows={history.map(h=>[display(String(h.action)),String(h.before_json||"—"),String(h.after_json||"—"),String(h.actor_name||"系统"),<DateCell key="d" value={h.created_at}/>])}/>}
 <div className="form-actions"><button type="button" className="btn" onClick={()=>setShow(null)}>关闭</button></div></Modal>}
 </PageFrame>;
}
