"use client";
import styles from "@/components/Directory.module.css";
import {DirectoryPages,WecomSync} from "@/components/WecomDirectoryControls";
import {askIdentityVerification} from "@/components/CustomerProfiles";
import {PageFrame,SummaryBand} from "@/components/DesignSystem";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {Plus,Search,RefreshCcw,UserRoundCheck,ShieldOff,MessageCircle,ExternalLink,Tags,UsersRound} from "lucide-react";
import {api,jsonPost,type RecordRow,formatDate,display,typeMap,dateInputFuture} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {PageHeading,Modal,Field,Feedback,SubmitButton,Status,Table,DateCell} from "@/components/Ui";
export default function Customers(){
 const[filter,setFilter]=useState("");const[segmentId,setSegmentId]=useState("");const[tagId,setTagId]=useState("");const[customerStatus,setCustomerStatus]=useState("");
 const [page,setPage]=useState(1);const pageSize=50;
 const [source,setSource]=useState("");const[selected,setSelected]=useState<number[]>([]);
 const params=new URLSearchParams({page:String(page),pageSize:String(pageSize)});if(source)params.set("source",source);if(filter)params.set("q",filter);if(segmentId)params.set("segmentId",segmentId);if(tagId)params.set("tagId",tagId);if(customerStatus)params.set("status",customerStatus);
 const {rows,loading,error,reload:refresh}=useRows("customers?"+params.toString(),filter);
 const action=useAction();
 const detailRequest=useRef(0);
 function reload(){
  detailRequest.current++;
  setSelected([]);
  void refresh();
 }
 const[show,setShow]=useState<"create"|"detail"|"round"|"permission"|"classification"|"segmentNew"|"tagNew"|"bulk"|null>(null);const[focus,setFocus]=useState<RecordRow|null>(null);const[people,setPeople]=useState<RecordRow[]>([]);const[works,setWorks]=useState<RecordRow[]>([]);
 const[segments,setSegments]=useState<RecordRow[]>([]);const[tags,setTags]=useState<RecordRow[]>([]);const[classSegment,setClassSegment]=useState("");const[classTags,setClassTags]=useState<number[]>([]);const[newLabel,setNewLabel]=useState("");const[newDescription,setNewDescription]=useState("");
 const[nickname,setNickname]=useState("");const[uid,setUid]=useState("");const[profileUrl,setProfileUrl]=useState("");const[sourceWork,setSourceWork]=useState("");const[sourceComment,setSourceComment]=useState("");const[allowed,setAllowed]=useState(false);const[consent,setConsent]=useState("");
 const comments=useRows(show==="create"&&sourceWork?`works/${sourceWork}/comments`:null);
 const[authorId,setAuthorId]=useState("");const[assistantId,setAssistantId]=useState("");const[message,setMessage]=useState("");const[deadline,setDeadline]=useState(dateInputFuture(6));
 const loadTaxonomy=()=>{api<RecordRow[]>("customers/segments").then(setSegments).catch(()=>{});api<RecordRow[]>("customers/tags").then(setTags).catch(()=>{});};
 useEffect(()=>{Promise.all([api<RecordRow[]>("people/assignees"),api<RecordRow[]>("works")]).then(([p,w])=>{setPeople(p);setWorks(w)}).catch(()=>{});loadTaxonomy();},[]);
 async function open(row:RecordRow){const request=++detailRequest.current;action.reset();const customer=await action.run(()=>api<RecordRow>(`customers/${row.id}`),"");if(customer&&request===detailRequest.current){setAuthorId("");setAssistantId("");setMessage("");setDeadline(dateInputFuture(6));setFocus(customer);setShow("detail");setAllowed(Boolean(customer.contact_allowed));setConsent(String(customer.consent_basis||""));setClassSegment(String(customer.segment_id||""));setClassTags((customer.tag_ids as number[]||[]).map(Number));}}
 async function create(e:FormEvent){e.preventDefault();const res=await action.run(()=>jsonPost("customers",{nickname,externalUid:uid||null,profileUrl:profileUrl||null,sourceWorkId:sourceWork?Number(sourceWork):null,sourceCommentId:sourceComment?Number(sourceComment):null,contactAllowed:allowed,consentBasis:consent||null}),"客户档案已保存");if(res){setShow(null);reload();}}
 async function verifyIdentity(){if(!focus)return;const basis=askIdentityVerification(focus);if(basis===null)return;const res=await action.run(()=>jsonPost<RecordRow>(`customers/${focus.id}/verify-identity`,{identityStatus:"VERIFIED",reason:basis}),"客户身份已核验");if(res){setFocus(res);reload();}}
 // 合并不可撤销：目标须为数字 ID，原因至少 4 个字（界面此前只在提示文字里写了 4 个字，并未拦截）。
 async function mergeCustomer(){if(!focus)return;const target=prompt(`将「${focus.nickname}」合并到目标客户：请输入目标客户的数字 ID（当前客户随后标记为已合并）`);if(!target)return;if(!/^[1-9]\d*$/.test(target.trim())){alert("目标客户须为数字 ID，未执行合并");return;}const reason=prompt("请输入合并原因（至少 4 个字，写入审计记录）");if(!reason)return;if(reason.trim().length<4){alert("合并原因至少 4 个字，未执行合并");return;}const res=await action.run(()=>jsonPost(`customers/${focus.id}/merge`,{targetCustomerId:Number(target.trim()),reason:reason.trim()}),"客户已合并");if(res){setShow(null);reload();}}
 function startCustomer(){
  action.reset();
  setFocus(null);setNickname("");setUid("");setProfileUrl("");
  setSourceWork("");setSourceComment("");setAllowed(false);setConsent("");
  setShow("create");
 }
 async function firstRound(e:FormEvent){e.preventDefault();const res=await action.run(()=>jsonPost(`customers/${focus?.id}/contact-rounds`,{authorId:Number(authorId),assistantId:Number(assistantId),privateMessage:message,deadline:new Date(deadline).toISOString()}),"首轮独立联系任务已创建");if(res){setShow(null);reload();}}
 async function updatePermission(e:FormEvent){e.preventDefault();const res=await action.run(()=>jsonPost(`customers/${focus?.id}/contact-permission`,{contactAllowed:allowed,consentBasis:consent}),"联系依据已更新");if(res){setShow(null);reload();}}
 async function saveClassification(e:FormEvent){e.preventDefault();if(!focus||!classSegment||action.busy)return;const result=await action.run(()=>api<RecordRow>(`customers/${focus.id}/classification`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({segmentId:Number(classSegment),tagIds:classTags})}),"客户分组及标签已保存");if(result){setFocus(result);setShow("detail");reload();loadTaxonomy();}}
 async function createTaxonomy(e:FormEvent){e.preventDefault();const result=await action.run(()=>jsonPost(show==="segmentNew"?"customers/segments":"customers/tags",show==="segmentNew"?{name:newLabel,description:newDescription}:{name:newLabel}),"客户分类字典已创建");if(result){setShow(null);setNewLabel("");setNewDescription("");loadTaxonomy();}}
 async function stopContact(){if(!focus || !confirm(`确认停止联系 ${focus.nickname}？后续未执行任务将自动终止。`))return;const reason=prompt("请输入明确停止联系原因");if(!reason)return;const res=await action.run(()=>jsonPost(`customers/${focus.id}/do-not-contact`,{reason}),"停止联系成功");if(res){setShow(null);reload();}}
 function changeFilter(setter:(value:string)=>void,value:string){
  detailRequest.current++;
  setter(value);setPage(1);setSelected([]);
 }
 function clearFilters(){
  changeFilter(setFilter,"");
  setSource("");setSegmentId("");setTagId("");setCustomerStatus("");
 }
 function selectOne(id:number){setSelected(old=>old.includes(id)?old.filter(value=>value!==id):[...old,id]);}
 async function bulkClassify(e:FormEvent){e.preventDefault();if(!selected.length||loading||error||action.busy)return;const saved=await action.run(()=>jsonPost("customers/classification",{customerIds:selected,segmentId:classSegment?Number(classSegment):null,tagIds:classTags}),"所选客户分类已保存");if(saved){setShow(null);reload();loadTaxonomy();}}
 const filtered=rows;
 const isFiltered=Boolean(filter||source||segmentId||tagId||customerStatus);
 const ready=!loading&&!error;
 const selectable=filtered.filter(c=>c.status!=="MERGED").map(c=>Number(c.id));
 const selectedHere=selectable.filter(id=>selected.includes(id)).length;
 function togglePage(checked:boolean){
  setSelected(prev=>checked?[...new Set([...prev,...selectable])]:prev.filter(id=>!selectable.includes(id)));
 }
 return <div className={styles.controls}><PageFrame kind="table" label="客户档案管理"><PageHeading eyebrow="CUSTOMERS" title="客户档案" description="同步企微可见范围内的外部联系人，按分组、标签或公域身份定位客户。" actions={<div className={`inline-actions ${styles.headingActions}`}><WecomSync scope="customers" onComplete={()=>{reload();loadTaxonomy();}}/><button className="btn" disabled={action.busy} onClick={()=>{action.reset();setNewLabel("");setNewDescription("");setShow("segmentNew")}}><UsersRound size={14}/> 客户分组</button><button className="btn" disabled={action.busy} onClick={()=>{action.reset();setNewLabel("");setNewDescription("");setShow("tagNew")}}><Tags size={14}/> 客户标签</button><button className="btn btn-primary" onClick={startCustomer} disabled={action.busy}><Plus size={15}/> 新建客户</button></div>}/>
 <SummaryBand items={[
  {label:"筛选结果",value:ready?Number(filtered[0]?.total_count??filtered.length):"—"},
  {label:"本页新线索",value:ready?filtered.filter(c=>c.status==="NEW").length:"—"},
  {label:"本页待回访",value:ready?filtered.filter(c=>c.status==="FOLLOWUP_PENDING").length:"—"},
 ]}/>
 {!show&&<Feedback error={action.error} message={action.message}/>}
 <div className={styles.results}>
 <div className={`table-toolbar ${styles.toolbar}`}><div className={`filters ${styles.filters}`} role="group" aria-label="客户筛选"><div className="search-inline"><Search size={16}/><input aria-label="搜索客户编号、昵称、企微或渠道 ID" placeholder="搜索客户编号、昵称、企微或渠道 ID" value={filter} onChange={e=>changeFilter(setFilter,e.target.value)}/></div>
 <select className="filter-select" aria-label="客户来源" value={source} onChange={e=>changeFilter(setSource,e.target.value)}><option value="">全部来源</option><option value="wecom">企微当前客户</option><option value="archived">企微历史客户</option><option value="local">本地客户</option></select>
 <select className="filter-select" aria-label="客户分组筛选" value={segmentId} onChange={e=>changeFilter(setSegmentId,e.target.value)}><option value="">全部客户分组</option>{segments.map(s=><option value={String(s.id)} key={String(s.id)}>{String(s.name)} ({String(s.customer_count||0)})</option>)}</select>
 <select className="filter-select" aria-label="客户标签筛选" value={tagId} onChange={e=>changeFilter(setTagId,e.target.value)}><option value="">全部客户标签</option>{tags.map(t=><option value={String(t.id)} key={String(t.id)}>{String(t.name)}</option>)}</select>
 <select className="filter-select" aria-label="客户状态筛选" value={customerStatus} onChange={e=>changeFilter(setCustomerStatus,e.target.value)}><option value="">全部状态</option><option value="NEW">新线索</option><option value="RESPONDED">已回复</option><option value="REFUSED">拒绝联系</option><option value="FOLLOWUP_PENDING">待回访</option></select></div>
 <div className={styles.queryActions}>
  {isFiltered&&<button type="button" className="btn-link" onClick={clearFilters}>清除筛选</button>}
  <button className="btn" disabled={loading} onClick={reload}><RefreshCcw size={15}/> 刷新</button>
 </div></div>
 {ready&&filtered.length>0&&<div className={styles.selection} data-active={selected.length>0}>
  <label className="check-line"><input type="checkbox" aria-label="选择本页可操作客户" disabled={!selectable.length}
   ref={input=>{if(input)input.indeterminate=selectedHere>0&&selectedHere<selectable.length;}}
   checked={selectable.length>0&&selectedHere===selectable.length} onChange={e=>togglePage(e.target.checked)}/>选择本页</label>
  {selected.length>0&&<>
   <span role="status">已选 {selected.length} 位客户</span>
   {selectedHere<selected.length&&<small>含其他页 {selected.length-selectedHere} 位</small>}
   <button className="btn btn-sm" disabled={action.busy} onClick={()=>{action.reset();setClassSegment("");setClassTags([]);setShow("bulk");}}>批量分组打标</button>
   {selected.length<=100?<a className="btn btn-sm btn-primary" href={`/admin/tasks?customerIds=${selected.join(",")}`}>批量派工单</a>:<span className="muted">每批工单最多 100 位客户</span>}
   <button className="btn-link" onClick={()=>setSelected([])}>清除选择</button>
  </>}
 </div>}
 {loading?<p className={styles.pending} role="status">正在查询客户…</p>:error?<Feedback error={error}/>:<Table head={["选择","客户编号","客户","跟进成员","客户分组","标签","跟进状态","操作"]} rows={filtered.map(c=>[
 <input key="select" aria-label={`选择客户 ${c.nickname}`} type="checkbox" disabled={c.status==="MERGED"} checked={selected.includes(Number(c.id))} onChange={()=>selectOne(Number(c.id))}/>,<span className="code" key="code">{String(c.customer_no)}</span>,<div key="nick"><a className="link-blue" href={`/admin/customers/${c.id}`}>{String(c.nickname)}</a><div className="small muted">{c.external_userid?(c.wecom_active?"企业微信":"企微历史客户"):"本地客户"}</div></div>,String(c.follower_names||"—"),String(c.segment_name||"未分组"),<div key="tags" className="tag-list">{String(c.tag_names||"").split(",").filter(Boolean).map(t=><span key={t} className="tiny-tag">{t}</span>)}{!c.tag_names&&<span className="muted small">无标签</span>}</div>,<Status value={c.status} key="status"/>,<button key="action" className="btn btn-sm" disabled={action.busy} onClick={()=>open(c)}>档案 / 跟进</button>
 ])}/>}
 </div>
 {ready&&<DirectoryPages page={page} size={pageSize} rows={filtered} onPage={next=>{detailRequest.current++;setPage(next);}}/>}
 {show==="bulk"&&<Modal title={`批量分组打标 · ${selected.length} 位客户`} onClose={()=>setShow(null)}><form onSubmit={bulkClassify}>
 <Field label="客户分组"><select value={classSegment} onChange={e=>setClassSegment(e.target.value)}><option value="">保留当前分组</option>{segments.filter(s=>s.active!==false).map(s=><option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}</select></Field>
 <Field label="追加客户标签"><div className="tag-choices">{tags.map(t=><label className="check-line" key={String(t.id)}><input type="checkbox" checked={classTags.includes(Number(t.id))} onChange={e=>setClassTags(old=>e.target.checked?[...old,Number(t.id)]:old.filter(value=>value!==Number(t.id)))}/>{String(t.name)}</label>)}</div></Field>
 <Feedback error={action.error}/><div className="form-actions"><SubmitButton busy={action.busy} disabled={!ready||!selected.length||(!classSegment&&!classTags.length)}>保存分类</SubmitButton></div></form></Modal>}
 {show==="create"&&<Modal title="创建或匹配唯一客户档案" onClose={()=>setShow(null)}><form onSubmit={create}>
 <Field label="客户昵称"><input required value={nickname} onChange={e=>setNickname(e.target.value)}/></Field>
 <div className="form-grid"><Field label="抖音 ID（可选）"><input value={uid} onChange={e=>setUid(e.target.value)}/></Field><Field label="抖音主页（可选，提交后待核验）"><input type="url" value={profileUrl} onChange={e=>setProfileUrl(e.target.value)}/></Field></div>
 <div className="info-note">身份核验状态由服务端判定：未录入身份为“未核验”，录入 UID/主页为“待核验”，命中既有身份为“已核验”。昵称相同不会合并。</div>
 <Field label="来源作品"><select value={sourceWork} onChange={e=>{setSourceWork(e.target.value);setSourceComment("");}}><option value="">暂不关联</option>{works.map(w=><option key={String(w.id)} value={String(w.id)}>W{String(w.id)} · {String(w.author_name)}</option>)}</select></Field>
 {sourceWork&&<Field label="来源评论（可选，打通评论→客户来源）"><select disabled={comments.loading||Boolean(comments.error)} value={sourceComment} onChange={e=>setSourceComment(e.target.value)}><option value="">{comments.loading?"正在读取评论…":"不关联具体评论"}</option>{comments.rows.map(c=><option key={String(c.id)} value={String(c.id)}>C{String(c.id)} · {String(c.nickname)}：{String(c.content).slice(0,24)}</option>)}</select></Field>}
 {sourceWork&&<Feedback error={comments.error}/> }
 <label className="check-line"><input type="checkbox" checked={allowed} onChange={e=>setAllowed(e.target.checked)}/> 客户存在真实有效的联系依据</label>
 {allowed&&<Field label="联系依据（必填）"><textarea required value={consent} onChange={e=>setConsent(e.target.value)} placeholder="如：客户主动留言咨询并允许通过平台私信进一步答复；请说明平台允许的联系方式"/></Field>}
 <div className="info-note">未核验身份仅建立独立档案；昵称相同不会合并。尚未取得联系许可的客户不得下发外联任务。</div>
 <Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow(null)}>取消</button><SubmitButton busy={action.busy}>保存客户</SubmitButton></div>
 </form></Modal>}
 {show==="detail"&&focus&&<Modal title={`客户档案 · ${focus.customer_no}`} onClose={()=>setShow(null)}>
 <div className="detail-list">{[["客户昵称",focus.nickname],["客户分组",focus.segment_name||"未分组"],["客户标签",(focus.tags as RecordRow[]||[]).map(t=>String(t.name)).join("、")||"暂无"],["身份核验",display(focus.identity_status)],["当前归属",(focus.owner as RecordRow|undefined)?.name||"未分配"],["当前状态",display(focus.status)],["联系许可",focus.contact_allowed?"已登记":"未登记"],["禁止联系",focus.do_not_contact?"是":"否"]].map(([label,value])=><div className="detail-field" key={String(label)}><label>{String(label)}</label><strong>{String(value)}</strong></div>)}</div>
 <h3 className="section-label">身份标识</h3>{(focus.identities as RecordRow[]||[]).length===0?<p className="muted">尚未录入 UID 或主页</p>:(focus.identities as RecordRow[]||[]).map(i=><p className="small" key={String(i.id)}>{display(i.identity_kind)} · {i.verified?"已核验":"待核验"}{i.verification_source?` · ${display(i.verification_source)}`:""}</p>)}
 <h3 className="section-label">来源作品</h3>{(focus.sources as RecordRow[]||[]).length===0?<p className="muted">暂无作品来源</p>:(focus.sources as RecordRow[]).map(s=><p className="small" key={String(s.id)}>W{String(s.work_id)} · 评论 {s.comment_id?`C${String(s.comment_id)}`:"未关联"} · <a href={String(s.work_url)} className="link-blue" rel="noopener noreferrer" target="_blank">查看来源 <ExternalLink size={12}/></a></p>)}
 <h3 className="section-label">联系证据（按次留存）</h3>{(focus.attempts as RecordRow[]||[]).length===0?<p className="muted">暂无提交证据</p>:(focus.attempts as RecordRow[]).slice(0,8).map(a=><p className="small" key={String(a.id)}>第{String(a.attempt_no)}次 · {String(a.person_name||"")} · {display(a.reply_status)} · {formatDate(a.created_at)}</p>)}
 <h3 className="section-label">联系任务时间线</h3><div className="timeline">{(focus.timeline as RecordRow[]||[]).length===0?<p className="muted">暂未创建联系任务</p>:(focus.timeline as RecordRow[]).map(t=><div className="timeline-item" key={String(t.id)}><b>{display(t.type,typeMap)} · {display(t.status)}</b><small>{String(t.assignee_name)} / {formatDate(t.created_at)}</small></div>)}</div>
 <div className="inline-actions"><a className="btn" href={`/admin/customers/${String(focus.id)}`}>完整档案 / 渠道画像</a>{focus.status!=="MERGED"&&<a className="btn btn-primary" href={`/admin/tasks?customerId=${focus.id}`}>给客户派工单</a>}<button className="btn" onClick={()=>setShow("classification")}><Tags size={14}/> 分组及标签</button><button className="btn" onClick={()=>setShow("permission")}><UserRoundCheck size={14}/> 联系依据</button>{focus.identity_status!=="VERIFIED"&&<button className="btn" onClick={verifyIdentity}><UserRoundCheck size={14}/> 核验身份</button>}<button className="btn" onClick={mergeCustomer}>合并客户</button><button className="btn btn-primary" onClick={()=>setShow("round")} disabled={Boolean(focus.do_not_contact) || !Boolean(focus.contact_allowed)}><MessageCircle size={14}/> 首轮联系</button><button className="btn btn-danger" onClick={stopContact}><ShieldOff size={14}/> 停止联系</button></div><Feedback error={action.error} message={action.message}/>
 </Modal>}
 {show==="classification"&&<Modal title={`客户分组与标签 · ${focus?.nickname||""}`} onClose={()=>setShow("detail")}><form onSubmit={saveClassification}>
 <Field label="客户分组"><select required value={classSegment} onChange={e=>setClassSegment(e.target.value)}><option value="">请选择分组</option>{segments.map(s=><option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}</select></Field>
 <Field label="客户标签（最多 30 个）"><div className="tag-choices">{tags.length===0?<p className="muted">尚无客户标签，请先创建标签</p>:tags.map(t=><label className="check-line" key={String(t.id)}><input type="checkbox" checked={classTags.includes(Number(t.id))} onChange={e=>setClassTags(old=>e.target.checked?[...old,Number(t.id)]:old.filter(v=>v!==Number(t.id)))}/>{String(t.name)}</label>)}</div></Field>
 <div className="info-note">分组、标签只用于管理和筛选，不改变客户身份去重、联系授权或拒绝联系状态。</div><Feedback error={action.error}/><div className="form-actions"><button className="btn" type="button" onClick={()=>setShow("detail")}>返回</button><SubmitButton busy={action.busy} disabled={!focus||!classSegment}>保存分类</SubmitButton></div></form></Modal>}
 {(show==="segmentNew"||show==="tagNew")&&<Modal title={show==="segmentNew"?"创建客户分组":"创建客户标签"} onClose={()=>setShow(null)}><form onSubmit={createTaxonomy}><Field label={show==="segmentNew"?"客户分组名称":"客户标签名称"}><input required maxLength={show==="segmentNew"?100:60} value={newLabel} onChange={e=>setNewLabel(e.target.value)}/></Field>{show==="segmentNew"&&<Field label="分组说明"><textarea value={newDescription} onChange={e=>setNewDescription(e.target.value)}/></Field>}<Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow(null)}>取消</button><SubmitButton busy={action.busy}>创建</SubmitButton></div></form></Modal>}
 {show==="permission"&&<Modal title="更新客户联系依据" onClose={()=>setShow("detail")}><form onSubmit={updatePermission}>
 <label className="check-line"><input type="checkbox" checked={allowed} onChange={e=>setAllowed(e.target.checked)}/> 允许在平台规则及客户意愿范围内联系</label>
 <Field label="联系依据说明"><textarea required={allowed} value={consent} onChange={e=>setConsent(e.target.value)} placeholder="请填写可核查的联系依据"/></Field><Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow("detail")}>返回</button><SubmitButton busy={action.busy}>保存</SubmitButton></div>
 </form></Modal>}
 {show==="round"&&<Modal title="创建作者 + 助理并行联系" onClose={()=>setShow("detail")}><form onSubmit={firstRound}>
 <div className="info-note">两名有身份的执行人员分别领取任务、人工联系并提交截图。任一方收到回复，其他尚未执行的任务自动停止。</div>
 <div className="form-grid"><Field label="作者"><select required value={authorId} onChange={e=>setAuthorId(e.target.value)}><option value="">请选择作者</option>{people.filter(p=>p.person_type==="author").map(p=><option key={String(p.id)} value={String(p.id)}>{String(p.person_no)} · {String(p.name)}</option>)}</select></Field>
 <Field label="官方助理"><select required value={assistantId} onChange={e=>setAssistantId(e.target.value)}><option value="">请选择助理</option>{people.filter(p=>p.person_type==="assistant").map(p=><option key={String(p.id)} value={String(p.id)}>{String(p.person_no)} · {String(p.name)}</option>)}</select></Field></div>
 <Field label="私信内容（真实、明确身份）"><textarea required value={message} onChange={e=>setMessage(e.target.value)} placeholder="您好，这里是作品相关官方助理，看到您主动咨询了相关问题，如仍需要了解我们可以为您答复。"/></Field>
 <Field label="截止时间"><input type="datetime-local" required value={deadline} onChange={e=>setDeadline(e.target.value)}/></Field>
 <Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow("detail")}>取消</button><SubmitButton busy={action.busy}>创建两条任务</SubmitButton></div>
 </form></Modal>}
 </PageFrame></div>;
}
