"use client";
import {useState,useEffect,type FormEvent} from "react";
import {Plus,Send,RefreshCcw} from "lucide-react";
import {api,jsonPost,dateInputFuture,type RecordRow} from "@/lib/api";
import {useRows,useAction} from "@/lib/hooks";
import {PageHeading,Empty,Modal,Field,Feedback,SubmitButton,Table,DateCell} from "@/components/Ui";
import {PageFrame} from "@/components/DesignSystem";
export default function Batches(){
 const [search,setSearch]=useState("");
 const{rows,loading,error,reload}=useRows("publish-batches");const action=useAction();const[show,setShow]=useState(false);const[people,setPeople]=useState<RecordRow[]>([]);const[groups,setGroups]=useState<RecordRow[]>([]);const[tags,setTags]=useState<RecordRow[]>([]);const[content,setContent]=useState<RecordRow[]>([]);
 const[title,setTitle]=useState("");const[contentId,setContentId]=useState("");const[selected,setSelected]=useState<number[]>([]);const[pickerGroup,setPickerGroup]=useState("");const[pickerTag,setPickerTag]=useState("");const[deadline,setDeadline]=useState(dateInputFuture(24));const[interval,setInterval]=useState(60);const[max,setMax]=useState(10);
 useEffect(()=>{Promise.all([api<RecordRow[]>("people/assignees"),api<RecordRow[]>("people/groups"),api<RecordRow[]>("people/tags"),api<RecordRow[]>("content-packages")]).then(([p,g,t,c])=>{setPeople(p);setGroups(g);setTags(t);setContent(c.filter(x=>x.review_status==="APPROVED"));}).catch(()=>{});},[]);
 async function submit(e:FormEvent){e.preventDefault();const result=await action.run(()=>jsonPost("publish-batches",{title,contentId:Number(contentId),assigneeIds:selected,deadline:new Date(deadline).toISOString(),reminderInterval:interval,reminderMax:max}),"批次已下发");if(result){setShow(false);reload();}}
 function toggle(id:number){setSelected(s=>s.includes(id)?s.filter(x=>x!==id):[...s,id]);}
 const eligible=people.filter(p=>["creator","author"].includes(String(p.person_type)));
 const filteredCreators=eligible.filter(p=>(!pickerGroup||String(p.group_name??"")===pickerGroup)&&(!pickerTag||String(p.tag_ids??"").split(",").filter(Boolean).includes(pickerTag)));
 function selectAllFiltered(){const ids=filteredCreators.map(p=>Number(p.id));setSelected(s=>Array.from(new Set([...s,...ids])));}
 function clearSelected(){setSelected([]);}
 const query=search.trim().toLocaleLowerCase();
 const visible=rows.filter(row=>(!query||[row.id,row.title,row.content_title,`B${row.id}`].some(value=>String(value??"").toLocaleLowerCase().includes(query))));
 return <><PageHeading eyebrow="PUBLISH CAMPAIGNS" title="发布批次" description="一次选择多个素人，由系统创建独立任务卡片并生成待处理通知。" actions={<button className="btn btn-primary" onClick={()=>{action.reset();setShow(true)}}><Plus size={16}/> 新建发布批次</button>}/>
 <PageFrame kind="table" label="发布批次列表">
  <div className="table-toolbar"><div className="filters">
   <input type="search" className="filter-input" aria-label="搜索发布批次" placeholder="批次编号、名称或内容包" value={search} onChange={e=>setSearch(e.target.value)}/>

   {(search)&&<button type="button" className="btn btn-sm" onClick={()=>{setSearch("");}}>清除筛选</button>}
  </div><button type="button" className="btn" onClick={reload} disabled={loading}><RefreshCcw size={14}/> 刷新列表</button></div>
  <Feedback error={error||action.error} message={action.message}/>
  <div aria-busy={loading}>
   {loading?<p className="muted" role="status">加载发布批次中…</p>:!error&&<>
    <p className="muted small" role="status">显示 {visible.length} / {rows.length} 条已载入记录</p>
    {visible.length===0?<Empty message={query?"没有符合当前筛选的记录。":"暂无发布批次。审核内容包后可创建批次。"}/>:<Table head={["批次编号","名称","关联内容包","截止时间","派发任务","创建时间"]} rows={visible.map(row=>[
 <span className="code" key="id">B{String(row.id)}</span>,<b key="title">{String(row.title)}</b>,String(row.content_title),<DateCell value={row.deadline_at} key="due"/>,<strong key="cnt">{String(row.task_count)}</strong>,<DateCell value={row.created_at} key="time"/>
 ])}/>}
   </>}
  </div>
 </PageFrame>
 {show&&<Modal title="创建并分配发布任务" onClose={()=>setShow(false)}><form onSubmit={submit}>
 <Field label="批次名称"><input value={title} onChange={e=>setTitle(e.target.value)} required placeholder="2026-11-24 内容发布"/></Field>
 <Field label="选择已审核内容包"><select required value={contentId} onChange={e=>setContentId(e.target.value)}><option value="">请选择内容包</option>{content.map(c=><option key={String(c.id)} value={String(c.id)}>{String(c.title)}</option>)}</select></Field>
 <Field label={`按分组或标签筛选发布人员（符合 ${filteredCreators.length} 人 · 已选 ${selected.length} 人）`}>
  <div className="form-grid" style={{marginBottom:8}}>
   <select aria-label="按分组筛选发布人员" className="filter-select" value={pickerGroup} onChange={e=>setPickerGroup(e.target.value)}><option value="">全部分组</option>{groups.map(g=><option key={String(g.id)} value={String(g.name)}>{String(g.name)}</option>)}</select>
   <select aria-label="按标签筛选发布人员" className="filter-select" value={pickerTag} onChange={e=>setPickerTag(e.target.value)}><option value="">全部标签</option>{tags.map(t=><option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}</select>
  </div>
  <div className="inline-actions" style={{marginBottom:8}}>
   <button type="button" className="btn btn-sm" onClick={selectAllFiltered} disabled={filteredCreators.length===0}>全选当前筛选 ({filteredCreators.length})</button>
   <button type="button" className="btn btn-sm" onClick={clearSelected} disabled={selected.length===0}>清空已选</button>
  </div>
  <div className="multi-picker">{filteredCreators.map(p=><label key={String(p.id)} className="person-choice"><input type="checkbox" checked={selected.includes(Number(p.id))} onChange={()=>toggle(Number(p.id))}/><span>{String(p.person_no)} · {String(p.name)} <small>{String(p.group_name??"未分组")}{p.tag_names?` · ${String(p.tag_names)}`:""}</small></span></label>)}{filteredCreators.length===0&&<p className="muted small">当前分组/标签下无可用创作者或作者。</p>}</div>
 </Field>
 <div className="form-grid"><Field label="截止时间"><input type="datetime-local" value={deadline} onChange={e=>setDeadline(e.target.value)} required/></Field><Field label="提醒间隔（分钟）"><input type="number" min={5} max={1440} value={interval} onChange={e=>setInterval(Number(e.target.value))}/></Field></div>
 <Field label="最大自动催办次数"><input type="number" min={1} max={10} value={max} onChange={e=>setMax(Number(e.target.value))}/></Field>
 <Feedback error={action.error}/><div className="form-actions"><button className="btn" type="button" onClick={()=>setShow(false)}>取消</button><SubmitButton busy={action.busy} disabled={selected.length===0}><Send size={15}/> 创建 {selected.length} 条任务</SubmitButton></div>
 </form></Modal>}
 </>;
}
