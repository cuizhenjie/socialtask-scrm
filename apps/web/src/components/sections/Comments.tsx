"use client";
import {useState,useEffect,type FormEvent} from "react";
import {Plus,RefreshCcw,ExternalLink} from "lucide-react";
import {api,jsonPost,type RecordRow} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {PageHeading,Empty,Modal,Field,Feedback,SubmitButton,Table,DateCell} from "@/components/Ui";
import {PageFrame} from "@/components/DesignSystem";
export default function Comments(){
 const [search,setSearch]=useState("");const [listFilter,setListFilter]=useState("");
 const{rows,loading,error,reload}=useRows("comments");const action=useAction();const[show,setShow]=useState(false);const[works,setWorks]=useState<RecordRow[]>([]);
 const[workId,setWorkId]=useState("");const[nickname,setNickname]=useState("");const[uid,setUid]=useState("");const[content,setContent]=useState("");const[category,setCategory]=useState("咨询");
 useEffect(()=>{api<RecordRow[]>("works").then(setWorks).catch(()=>{});},[]);
 async function submit(e:FormEvent){e.preventDefault();const result=await action.run(()=>jsonPost(`works/${workId}/comments`,{nickname,externalUid:uid||null,content,category}),"真实评论已记录");if(result){setShow(false);reload();}}
 const query=search.trim().toLocaleLowerCase();
 const visible=rows.filter(row=>(!listFilter||String(row.category??"")===listFilter)&&(!query||[row.id,row.nickname,row.content,`W${row.work_id}`].some(value=>String(value??"").toLocaleLowerCase().includes(query))));
 return <><PageHeading eyebrow="REAL COMMENT RECORDS" title="评论与互动记录" description="人工登记真实评论原文、用户身份和来源作品；与官方助理评论工单分开管理。" actions={<button className="btn btn-primary" onClick={()=>{setShow(true);action.reset()}}><Plus size={15}/> 登记真实评论</button>}/>
 <PageFrame kind="table" label="真实评论列表">
  <div className="table-toolbar"><div className="filters">
   <input type="search" className="filter-input" aria-label="搜索真实评论" placeholder="评论昵称、原文或作品编号" value={search} onChange={e=>setSearch(e.target.value)}/>
   <select className="filter-select" aria-label="分类" value={listFilter} onChange={e=>setListFilter(e.target.value)}><option value="">全部分类</option>{[...new Set(rows.map(row=>String(row.category??"")).filter(Boolean))].sort().map(value=><option key={value}>{value}</option>)}</select>
   {(search||listFilter)&&<button type="button" className="btn btn-sm" onClick={()=>{setSearch("");setListFilter("");}}>清除筛选</button>}
  </div><button type="button" className="btn" onClick={reload} disabled={loading}><RefreshCcw size={14}/> 刷新列表</button></div>
  <Feedback error={error||action.error} message={action.message}/>
  <div aria-busy={loading}>
   {loading?<p className="muted" role="status">加载真实评论中…</p>:!error&&<>
    <p className="muted small" role="status">显示 {visible.length} / {rows.length} 条已载入记录</p>
    {visible.length===0?<Empty message={query||listFilter?"没有符合当前筛选的记录。":"暂无真实评论。可从已登记作品录入可核实的互动。"}/>:<Table head={["评论 ID","关联作品","评论用户","原始评论内容","分类","登记时间"]} rows={visible.map(c=>[
 <span className="code" key="id">#{String(c.id)}</span>,<a href={String(c.work_url)} target="_blank" rel="noopener noreferrer" key="link" className="link-blue">W{String(c.work_id)} <ExternalLink size={12}/></a>,String(c.nickname),<div key="content" className="wrap-cell">{String(c.content)}</div>,String(c.category),<DateCell value={c.created_at} key="time"/>
 ])}/>}
   </>}
  </div>
 </PageFrame>
 {show&&<Modal title="登记真实用户评论" onClose={()=>setShow(false)}><form onSubmit={submit}>
 <Field label="来源作品"><select required value={workId} onChange={e=>setWorkId(e.target.value)}><option value="">请选择</option>{works.map(w=><option value={String(w.id)} key={String(w.id)}>W{String(w.id)} · {String(w.author_name)}</option>)}</select></Field>
 <Field label="评论用户昵称"><input required value={nickname} onChange={e=>setNickname(e.target.value)}/></Field>
 <Field label="用户 UID（可选）"><input value={uid} onChange={e=>setUid(e.target.value)}/></Field>
 <Field label="实际评论原文"><textarea required value={content} onChange={e=>setContent(e.target.value)}/></Field>
 <Field label="咨询分类"><select value={category} onChange={e=>setCategory(e.target.value)}>{["咨询","价格","医生","预约","其他"].map(t=><option key={t}>{t}</option>)}</select></Field>
 <div className="info-note">只记录可核实的真实用户评论，不虚构用户信息、不自动爬取平台数据。</div>
 <Feedback error={action.error}/><div className="form-actions"><button type="button" className="btn" onClick={()=>setShow(false)}>取消</button><SubmitButton busy={action.busy}>保存评论</SubmitButton></div>
 </form></Modal>}
 </>;
}
