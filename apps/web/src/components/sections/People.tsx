"use client";
import styles from "@/components/Directory.module.css";
import {DepartmentTree,DirectoryPages,WecomSync} from "@/components/WecomDirectoryControls";
import {PageFrame,SummaryBand} from "@/components/DesignSystem";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {Plus,KeyRound,Search,RefreshCcw,Tags,UsersRound,Upload,Download} from "lucide-react";
import {api,jsonPost,jsonPatch,type RecordRow,display,typeMap} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {PageHeading,Modal,Field,Feedback,SubmitButton,Status,Table,DateCell} from "@/components/Ui";
type Mode="confirmCorp"|"create"|"import"|"credentials"|"edit"|"tags"|"groupNew"|"tagNew"|null;
type ImportRowInput={personNo:string;name:string;personType:string;groupName?:string;wecomUserId?:string;identityType?:string};
type ImportResult={total:number;imported_count:number;failed_count:number;errors:{row:number;person_no:string;error:string}[]};
function parseCsvLine(line:string):string[]{
 const out:string[]=[];let cur="",quoted=false;
 for(let i=0;i<line.length;i++){
  const ch=line[i];
  if(quoted){if(ch==='"'&&line[i+1]==='"'){cur+='"';i++;}else if(ch==='"')quoted=false;else cur+=ch;}
  else if(ch==='"')quoted=true;
  else if(ch===','||ch==='\t'){out.push(cur.trim());cur="";}
  else cur+=ch;
 }
 out.push(cur.trim());return out;
}
function parseImportRows(text:string):ImportRowInput[]{
 const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
 const rows:ImportRowInput[]=[];
 for(let i=0;i<lines.length;i++){
  const cols=parseCsvLine(lines[i]);
  if(i===0&&["personno","person_no","人员编号","编号"].includes((cols[0]||"").toLowerCase()))continue;
  rows.push({personNo:cols[0]||"",name:cols[1]||"",personType:cols[2]||"creator",groupName:cols[3]||"第一组",wecomUserId:cols[4]||"",identityType:cols[5]||"合作账号"});
 }
 return rows;
}
export default function People(){
 const [q,setQ]=useState("");const [group,setGroup]=useState("");const [role,setRole]=useState("");const [tag,setTag]=useState("");
 const [dept,setDept]=useState("");const [page,setPage]=useState(1);const pageSize=50;
 const [linkedPerson,setLinkedPerson]=useState<string|null>(null);const openedPerson=useRef("");
 useEffect(()=>{const id=new URLSearchParams(window.location.search).get("personId")||"";setLinkedPerson(/^[1-9][0-9]*$/.test(id)?id:"");},[]);
 const departments=useRows("wecom/directory/departments");
 const qs=new URLSearchParams({page:String(page),pageSize:String(pageSize)});if(dept)qs.set("departmentId",dept);if(linkedPerson)qs.set("personId",linkedPerson);if(q)qs.set("q",q);if(group)qs.set("group",group);if(role)qs.set("role",role);if(tag)qs.set("tagId",tag);
 const {rows,loading,error,reload}=useRows(linkedPerson===null?null:"people?"+qs.toString(),q);const action=useAction();
 const [groups,setGroups]=useState<RecordRow[]>([]),[tags,setTags]=useState<RecordRow[]>([]);
 const[mode,setMode]=useState<Mode>(null),[selected,setSelected]=useState<RecordRow|null>(null),[tagSelection,setTagSelection]=useState<number[]>([]);
 const[importText,setImportText]=useState(""),[importResult,setImportResult]=useState<ImportResult|null>(null);
 const[form,setForm]=useState({personNo:"",name:"",personType:"creator",groupName:"第一组",wecomUserId:"",identityType:"合作账号",username:"",password:"",status:"ACTIVE",description:""});
 const loadLookups=()=>{api<RecordRow[]>("people/groups").then(setGroups).catch(()=>{});api<RecordRow[]>("people/tags").then(setTags).catch(()=>{});};
 useEffect(()=>{loadLookups();},[]);
 function set<K extends keyof typeof form>(key:K,value:(typeof form)[K]){setForm(v=>({...v,[key]:value}));}
 function open(which:Mode,row?:RecordRow){action.reset();setSelected(row||null);setTagSelection(String(row?.tag_ids||"").split(",").filter(Boolean).map(Number));
  if(which==="import"){setImportResult(null);}
  // 新建分组的名称从空值开始：沿用上一次的分组名会让「直接提交」变成重复创建。
  setForm(v=>({...v,personNo:"",name:which==="edit"?String(row?.name||""):"",personType:"creator",groupName:which==="groupNew"?"":String(row?.group_name||"第一组"),wecomUserId:String(row?.wecom_userid||""),identityType:"合作账号",username:"",password:"",status:String(row?.status||"ACTIVE"),description:""}));setMode(which);
 }
 useEffect(()=>{
   if(!linkedPerson||openedPerson.current===linkedPerson)return;
   const member=rows.find(row=>String(row.id)===linkedPerson);
   if(!member)return;
   openedPerson.current=linkedPerson;
   if(!member.has_active_login&&member.status==="ACTIVE"&&member.wecom_directory_active!==false)open("credentials",member);
 },[linkedPerson,rows]);
 function clearMember(){
   const url=new URL(window.location.href);url.searchParams.delete("personId");window.history.replaceState(window.history.state,"",url);
   setLinkedPerson("");openedPerson.current="";setPage(1);
 }
 const ready=!loading&&!error;
 const isFiltered=Boolean(q||group||role||tag||dept||linkedPerson);
 function clearFilters(){
   if(linkedPerson)clearMember();
   setQ("");setGroup("");setRole("");setTag("");setDept("");setPage(1);
 }
 function downloadTemplate(){
  const csv="\uFEFFpersonNo,name,personType,groupName,wecomUserId,identityType\nS101,素人示例01,creator,第一组,,合作账号\nK101,客服示例01,support,第三组,kf_demo_01,官方客服\n";
  const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download="socialtask-people-template.csv";a.click();URL.revokeObjectURL(url);
 }
 async function submit(e:FormEvent){e.preventDefault();
  if(mode==="import"){
   const parsed=parseImportRows(importText);
   if(parsed.length===0){action.run(()=>Promise.reject(new Error("请上传 CSV 文件或粘贴至少一条人员数据")),"");return;}
   const res=await action.run(()=>jsonPost<ImportResult>("people/import",{rows:parsed}),"批量导入已执行");
   if(res){setImportResult(res);if(res.imported_count>0){reload();loadLookups();}}
   return;
  }
  const result=await action.run(async()=>{
  if(mode==="create")return jsonPost("people",{personNo:form.personNo,name:form.name,personType:form.personType,groupName:form.groupName,wecomUserId:form.wecomUserId||null,identityType:form.identityType});
  if(mode==="groupNew")return jsonPost("people/groups",{name:form.groupName,description:form.description});
  if(mode==="tagNew")return jsonPost("people/tags",{name:form.name});
  if(!selected)throw new Error("未选择人员");const id=selected.id;
  if(mode==="tags")return api(`people/${id}/tags`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({tagIds:tagSelection})});
  if(mode==="confirmCorp")return jsonPatch(`people/${id}`,{confirmWecomCorp:true,corp:selected.pending_wecom_corp,wecomUserId:selected.wecom_userid});
  if(mode==="credentials")return jsonPost(`people/${id}/credentials`,{username:form.username,password:form.password});
  return jsonPatch(`people/${id}`,{name:form.name,groupName:form.groupName,wecomUserId:form.wecomUserId,status:form.status});
 },"保存成功");if(result){setMode(null);reload();loadLookups();}}
 return <div className={styles.controls}><PageFrame kind="table" label="企业微信组织通讯录"><PageHeading eyebrow="DIRECTORY" title="组织通讯录" description="按企微应用可见范围同步部门、成员和所属关系。选择部门可查看直属成员。" actions={<div className={`inline-actions ${styles.headingActions}`}><WecomSync scope="organization" onComplete={()=>{void departments.reload();void reload();}}/><button className="btn" onClick={()=>open("groupNew")}><UsersRound size={14}/> 新建分组</button><button className="btn" onClick={()=>open("tagNew")}><Tags size={14}/> 新建标签</button><button className="btn" onClick={()=>open("import")}><Upload size={14}/> 批量导入</button><button className="btn btn-primary" onClick={()=>open("create")}><Plus size={15}/> 新增人员</button></div>}/>
  {linkedPerson&&<div className="inline-actions"><span>已定位成员 #{linkedPerson}</span><button className="btn btn-sm" onClick={clearFilters}>显示全部成员</button></div>}
  <DepartmentTree rows={departments.rows} selected={dept} onSelect={value=>{setDept(value);setPage(1);}}/><Feedback error={departments.error}/>
  <SummaryBand items={[
   {label:"筛选结果",value:ready?Number(rows[0]?.total_count??rows.length):"—"},
   {label:"本页已绑定企微",value:ready?rows.filter(p=>Boolean(p.wecom_userid)&&!p.pending_wecom_corp).length:"—"},
   {label:"本页可用成员",value:ready?rows.filter(p=>p.status==="ACTIVE"&&p.wecom_directory_active!==false).length:"—"},
  ]}/>
  {!mode&&<Feedback message={action.message}/>}
  <div className={styles.results}>
  <div className={`table-toolbar ${styles.toolbar}`}><div className={`filters ${styles.filters}`} role="group" aria-label="人员筛选"><div className="search-inline"><Search size={15}/><input aria-label="搜索编号、姓名、企微 UserID" value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="搜索编号、姓名、企微 UserID"/></div>
   <select className="filter-select" aria-label="人员分组" value={group} onChange={e=>{setGroup(e.target.value);setPage(1);}}><option value="">全部分组</option>{groups.map(g=><option key={String(g.id)} value={String(g.name)}>{String(g.name)} ({String(g.person_count||0)})</option>)}</select>
   <select className="filter-select" aria-label="人员角色" value={role} onChange={e=>{setRole(e.target.value);setPage(1);}}><option value="">全部角色</option>{["creator","author","assistant","support"].map(k=><option key={k} value={k}>{display(k,typeMap)}</option>)}</select>
   <select className="filter-select" aria-label="人员标签" value={tag} onChange={e=>{setTag(e.target.value);setPage(1);}}><option value="">全部标签</option>{tags.map(t=><option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}</select>
  </div>
  <div className={styles.queryActions}>
   {isFiltered&&<button type="button" className="btn-link" onClick={clearFilters}>清除筛选</button>}
   <button className="btn" disabled={loading} onClick={reload}><RefreshCcw size={15}/> 刷新</button>
  </div></div>
  {loading?<p className={styles.pending} role="status">正在查询成员…</p>:error?<Feedback error={error}/>:<Table head={["人员编号","姓名","所属部门","身份/分组","标签","企业微信","状态","操作"]} rows={rows.map(p=>[
   <span className="code" key="id">{String(p.person_no)}</span>,<b key="name">{String(p.name)}</b>,String(p.department_names||(p.wecom_directory_active===false?"已移出可见范围":"—")),<div key="role">{display(p.person_type,typeMap)}<div className="muted small">{String(p.group_name)}</div></div>,
   <div key="tags" className="tag-list">{String(p.tag_names||"").split(",").filter(Boolean).map(x=><span className="tiny-tag" key={x}>{x}</span>)}{!p.tag_names&&<span className="muted small">无标签</span>}</div>,
   <span key="user" className={"small"+(p.wecom_userid?"":" muted")}>{String(p.wecom_userid||"未绑定")}{Boolean(p.pending_wecom_corp)&&<span className="muted small"> · 待核验企业</span>}</span>,
   // 人员账号启用、但最近一次通讯录同步里已不可用的成员，单独标出来：他们不是被本系统停用的，恢复方式是在企微侧调整可见范围。
   p.wecom_directory_active===false&&p.status==="ACTIVE"?<span key="state" className="pill pill-orange" title="最近一次通讯录同步中该成员不可用（不在应用可见范围或企微侧已停用），人员账号本身仍启用">已移出企微可见范围</span>:<Status key="state" value={p.wecom_directory_active===false?"INACTIVE":p.status}/>,
   <div key="actions" className="row-actions">{Boolean(p.pending_wecom_corp)&&Boolean(p.may_confirm_corp)&&<button type="button" className="btn-link" onClick={()=>open("confirmCorp",p)}>核验企业归属</button>}<button type="button" className="btn-link" title="分配标签" onClick={()=>open("tags",p)}><Tags size={13}/> 标签</button><button type="button" className="btn-link" disabled={Boolean(p.has_active_login)||p.status!=="ACTIVE"||p.wecom_directory_active===false} title="成员执行端登录账号" onClick={()=>open("credentials",p)}><KeyRound size={13}/> {p.has_active_login?"已开通登录":"开通登录"}</button><button type="button" className="btn-link" title="编辑人员资料" onClick={()=>open("edit",p)}>编辑</button></div>
  ])}/>}
  </div>
  {ready&&<DirectoryPages page={page} size={pageSize} rows={rows} onPage={setPage}/>}
  {mode&&<Modal title={({confirmCorp:"核验企业归属",create:"新增人员",import:"批量导入人员",credentials:"创建执行端登录",edit:"编辑人员",tags:"分配人员标签",groupNew:"新建业务分组",tagNew:"新建人员标签"} as Record<NonNullable<Mode>,string>)[mode]} onClose={()=>setMode(null)}><form onSubmit={submit}>
   {mode==="confirmCorp"&&<p>请对照企业微信管理后台，确认 {String(selected?.name)}（{String(selected?.person_no)}）的 UserID 为 <b>{String(selected?.wecom_userid)}</b>，并且属于企业 <b>{String(selected?.pending_wecom_corp)}</b>。保存后将沿用此人员档案的登录权限和工单。</p>}
   {mode==="import"&&<>
    <div className="info-note">按行校验导入（单次最多 500 条）：合法行自动入库，编号或企微 UserID 重复的行自动跳过并列出失败原因，不会覆盖已有历史档案。</div>
    <div className="inline-actions" style={{marginBottom:12}}>
     <button type="button" className="btn btn-sm" onClick={downloadTemplate}><Download size={13}/> 下载 CSV 模板</button>
     <label className="btn btn-sm" style={{cursor:"pointer"}}><Upload size={13}/> 选择 CSV 文件<input type="file" accept=".csv,.txt,text/csv" style={{display:"none"}} onChange={async e=>{const f=e.target.files?.[0];if(f){setImportText(await f.text());setImportResult(null);}}}/></label>
    </div>
    <Field label="CSV 内容（列顺序：人员编号,姓名,角色,分组,企微UserID,身份类型）">
     <textarea rows={7} required value={importText} onChange={e=>setImportText(e.target.value)} placeholder={"personNo,name,personType,groupName,wecomUserId,identityType\nS101,素人甲,creator,第一组,,合作账号"}/>
    </Field>
    {importResult&&<div className="info-note" style={{display:"block"}}>
     <b>导入完成：共 {importResult.total} 条，成功 {importResult.imported_count} 条，失败 {importResult.failed_count} 条</b>
     {importResult.errors.length>0&&<ul style={{margin:"8px 0 0 18px",padding:0}}>{importResult.errors.map(err=><li key={`${err.row}-${err.person_no}`} className="small">第 {err.row} 行（{err.person_no||"空编号"}）：{err.error}</li>)}</ul>}
    </div>}
   </>}
   {mode==="groupNew"&&<><Field label="分组名称"><input required maxLength={100} value={form.groupName} onChange={e=>set("groupName",e.target.value)} placeholder="例如 第四组"/></Field><Field label="说明"><textarea value={form.description} onChange={e=>set("description",e.target.value)}/></Field></>}
   {mode==="tagNew"&&<Field label="标签名称"><input required maxLength={60} value={form.name} onChange={e=>set("name",e.target.value)} placeholder="例如 高优先级合作方"/></Field>}
   {mode==="tags"&&<><div className="info-note">为 {String(selected?.name||"该人员")} 选择标签，可多选，用于派单筛选与统计。</div><div className="tag-choices">{tags.length===0?<p className="muted">暂无标签，请先创建。</p>:tags.map(t=><label className="check-line" key={String(t.id)}><input type="checkbox" checked={tagSelection.includes(Number(t.id))} onChange={e=>setTagSelection(prev=>e.target.checked?[...prev,Number(t.id)]:prev.filter(x=>x!==Number(t.id)))}/>{String(t.name)}</label>)}</div></>}
   {mode==="create"&&<><div className="form-grid"><Field label="内部编号"><input required value={form.personNo} onChange={e=>set("personNo",e.target.value)} placeholder="S001 / A001"/></Field><Field label="姓名/昵称"><input required value={form.name} onChange={e=>set("name",e.target.value)}/></Field><Field label="人员角色"><select value={form.personType} onChange={e=>set("personType",e.target.value)}>{["author","creator","assistant","support"].map(x=><option key={x} value={x}>{display(x,typeMap)}</option>)}</select></Field><Field label="所属分组"><select value={form.groupName} onChange={e=>set("groupName",e.target.value)}>{groups.map(g=><option key={String(g.id)}>{String(g.name)}</option>)}</select></Field></div><Field label="企业微信 UserID（可选）"><input value={form.wecomUserId} onChange={e=>set("wecomUserId",e.target.value)}/></Field></>}
   {mode==="edit"&&<><Field label="姓名"><input required value={form.name} onChange={e=>set("name",e.target.value)}/></Field><div className="form-grid"><Field label="分组"><select value={form.groupName} onChange={e=>set("groupName",e.target.value)}>{groups.map(g=><option key={String(g.id)} value={String(g.name)}>{String(g.name)}</option>)}</select></Field><Field label="人员状态"><select value={form.status} onChange={e=>set("status",e.target.value)}><option value="ACTIVE">正常</option><option value="INACTIVE">停用（同时撤销登录）</option></select></Field></div>
    {/* 停用时登录账号一并停用；重新启用只恢复人员档案，不恢复登录，这里提前说明，避免以为保存后就能登录。 */}
    {selected?.status==="INACTIVE"&&form.status==="ACTIVE"&&<div className="info-note">重新启用不会恢复原登录账号：保存后请在列表中重新「开通登录」并设置新密码。</div>}
    <Field label="企业微信 UserID"><input value={form.wecomUserId} onChange={e=>set("wecomUserId",e.target.value)}/></Field></>}
   {mode==="credentials"&&<><div className="info-note">执行登录账号绑定 {String(selected?.name)} 的权限，不通过企业微信发送密码。</div><Field label="用户名"><input required value={form.username} onChange={e=>set("username",e.target.value)}/></Field><Field label="初始密码（至少12位）"><input type="password" autoComplete="new-password" minLength={12} required value={form.password} onChange={e=>set("password",e.target.value)}/></Field></>}
   <Feedback error={action.error} message={action.message}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setMode(null)}>{mode==="import"?"关闭":"取消"}</button><SubmitButton busy={action.busy}>{mode==="confirmCorp"?"确认归属":mode==="import"?"执行导入":"保存"}</SubmitButton></div>
  </form></Modal>}
 </PageFrame></div>;
}
