"use client";

import {useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import Link from "next/link";
import {ListChecks,ClipboardList,CheckCircle2,Clock3,ArrowRight,LogOut,RefreshCcw,ShieldCheck,Search,X} from "lucide-react";
import {BrandMark,PageFrame} from "@/components/DesignSystem";
import {AuthGate} from "@/components/AuthGate";
import {api,ApiError,type RecordRow,formatDate,display,typeMap} from "@/lib/api";
import {Status,Empty,Feedback} from "@/components/Ui";
import {readTaskFilter,filterQuery,type TaskFilter} from "./task-filter";
import styles from "./MobileWorkspace.module.css";

const PAGE_SIZE=50;
type Counts=Record<Exclude<TaskFilter,"ALL">,number>;
type TaskPage={revision:string;rows:RecordRow[];total:number;summary:Counts};
const summary = [
  {label:"待处理",filter:"PENDING",icon:ClipboardList},
  {label:"待审核",filter:"SUBMITTED",icon:Clock3},
  {label:"已完成",filter:"COMPLETED",icon:CheckCircle2}
] as const;
const tabs = [{label:"我的任务",filter:"ALL",icon:ListChecks},...summary] as const;

function matches(task: RecordRow, filter: TaskFilter) {
  return filter==="ALL" || task.status===filter || (filter==="PENDING" && task.status==="REWORK");
}

export default function MobilePage(){
  return <AuthGate>{user=>{
    const viewerId=String(user.id??"");
    if(!/^[1-9]\d*$/.test(viewerId))return <div className="boot" role="alert">无法确认账号，请重新登录。<Link className="btn" href="/login">重新登录</Link></div>;
    return <MobileHome key={viewerId} viewerId={viewerId}/>;
  }}</AuthGate>;
}

function MobileHome({viewerId}:{viewerId:string}){
  const router=useRouter();
  const [tasks,setTasks]=useState<RecordRow[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(true);
  const [filter,setFilter]=useState<TaskFilter>("ALL");
  const [query,setQuery]=useState("");
  const [leaving,setLeaving]=useState(false);
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [accountChanged,setAccountChanged]=useState(false);
  const [counts,setCounts]=useState<Counts|null>(null);
  const [ready,setReady]=useState(false);
  const [keyword,setKeyword]=useState("");
  const revision=useRef<string|null>(null);
  const composing=useRef(false);
  const loading=useRef<AbortController|null>(null);
  const search=useRef<HTMLInputElement>(null);

  async function reload(nextPage=1){
    if(loading.current)return;
    const controller=new AbortController();
    loading.current=controller;
    setBusy(true);
    setError("");
    try {
      const params=new URLSearchParams({
        page:String(nextPage),pageSize:String(PAGE_SIZE),viewerId,includeSummary:"1",q:keyword,status:filter,
      });
      // URLSearchParams 保留星号，代理仅接受编码后的特殊字符。
      const fetchPage=()=>api<TaskPage>("me/tasks?"+params.toString().replaceAll("*","%2A"),{signal:controller.signal});
      let data=await fetchPage();
      if(controller.signal.aborted)return;
      if(nextPage>1){
        // 转派和删除会导致偏移分页错位。等量换单也会改变版本，发现变化后重新读取第一页。
        const merged=new Map([...tasks,...data.rows].map(row=>[row.id,row]));
        if(data.revision!==revision.current||Number(data.total)!==total||merged.size!==Math.min(nextPage*PAGE_SIZE,total)){
          nextPage=1;
          setTasks([]);
          setTotal(0);
          setCounts(null);
          setPage(1);
          params.set("page","1");
          data=await fetchPage();
          if(controller.signal.aborted)return;
        }else{
          data={...data,rows:[...merged.values()]};
        }
      }
      revision.current=data.revision;
      setCounts(data.summary);
      setTotal(Number(data.total));
      setTasks(data.rows);
      setPage(nextPage);
    } catch(e) {
      if(controller.signal.aborted)return;
      if(e instanceof ApiError&&(e.status===409||e.status===401)){
        setTasks([]);
        setCounts(null);
        setQuery("");
        setTotal(0);
        setPage(1);
        if(e.status===409)setAccountChanged(true);
        return;
      }
      setError((e as Error).message);
    } finally {
      if(loading.current===controller){
        loading.current=null;
        setBusy(false);
      }
    }
  }
  useEffect(()=>{
    setFilter(readTaskFilter(window.location.search));
    setReady(true);
  },[]);
  useEffect(()=>{
    if(!ready||accountChanged)return;
    setBusy(true);
    setError("");
    setTasks([]);
    setTotal(0);
    setPage(1);
    const timer=window.setTimeout(()=>void reload(),keyword?250:0);
    return ()=>{
      window.clearTimeout(timer);
      loading.current?.abort();
      loading.current=null;
    };
  },[ready,viewerId,filter,keyword,accountChanged]);
  useEffect(()=>{
    if(accountChanged)window.location.reload();
  },[accountChanged]);

  async function logout(){
    if(leaving)return;
    setLeaving(true);
    try {
      const response=await fetch("/api/auth/logout",{method:"POST"});
      if(!response.ok)throw new Error();
      router.replace("/login");
    } catch {
      setLeaving(false);
      setError("退出失败，请检查网络后重试。");
    }
  }

  function selectFilter(value:TaskFilter){
    setFilter(value);
    const url=new URL(window.location.href);
    if(value==="ALL")url.searchParams.delete("filter");
    else url.searchParams.set("filter",value);
    window.history.replaceState(null,"",url);
    window.scrollTo({top:0});
  }
  function commitQuery(value:string){
    setQuery(value);
    const next=value.trim();
    if(!composing.current&&keyword!==next){
      setKeyword(next);
      setCounts(null);
    }
  }
  const title=filter==="ALL"?"全部任务":summary.find(item=>item.filter===filter)?.label+"任务";
  const initial=busy&&tasks.length===0;
  const more=page*PAGE_SIZE<total;
  if(accountChanged)return <div className="boot" role="status">账号已切换，正在重新加载任务…</div>;
  return <div className={`mobile-shell ${styles.home}`}>
    <div className="mobile-head">
      <div className="between">
        <div className="brand-mini"><BrandMark compact/><div><strong>SocialTask</strong><small>3COOL · 移动工作台</small></div></div>
        <button className="mobile-plain-btn" type="button" disabled={leaving} onClick={logout} aria-label="退出登录"><LogOut size={19}/></button>
      </div>
      <div className="mobile-greeting"><h1>我的任务</h1></div>
    </div>
    <main className="mobile-body"><PageFrame kind="workbench" label="我的任务列表">
      <div className="mobile-stats">{summary.map(item=>
        <button type="button" key={item.filter} className={`mobile-stat ${filter===item.filter?"selected":""}`}
          aria-pressed={filter===item.filter} onClick={()=>selectFilter(filter===item.filter?"ALL":item.filter)}>
          <span><item.icon size={16}/>{item.label}</span>
          <b>{counts?.[item.filter]??(tasks.length?tasks.filter(t=>matches(t,item.filter)).length:"—")}</b>
        </button>
      )}</div>
      <div className={styles.search}>
        <Search size={18} aria-hidden="true"/>
        <input ref={search} type="search" aria-label="搜索任务" placeholder="搜索任务标题、编号或执行人"
          value={query} onChange={e=>commitQuery(e.currentTarget.value)}
          onCompositionStart={()=>{composing.current=true;}}
          onCompositionEnd={e=>{composing.current=false;commitQuery(e.currentTarget.value);}}/>
        {query&&<button type="button" aria-label="清空搜索" onClick={()=>{composing.current=false;commitQuery("");search.current?.focus();}}><X size={18}/></button>}
      </div>
      <div className="between mobile-list-head">
        <div aria-live="polite"><b className="mobile-section-title">{title}</b>{!busy&&!error&&<small className="muted">{total||tasks.length} 条</small>}</div>
        <button type="button" className="btn btn-sm" onClick={()=>reload()} disabled={busy}><RefreshCcw size={15} className={busy?"spin":""}/> 刷新</button>
      </div>
      {more&&<p className={styles.scope}>已加载 {tasks.length} / {total} 条</p>}
      <Feedback error={error}/>
      {initial?<div className="panel mobile-loading" role="status">正在读取任务…</div>
        :tasks.length===0?<div className={`panel ${styles.empty}`}>
          <Empty message={error?"读取失败，请刷新重试":keyword?"没有匹配的任务":filter==="ALL"?"当前没有被分配的任务":"该状态暂无任务"}/>
          {(keyword||filter!=="ALL")&&<button type="button" className="btn" onClick={()=>{commitQuery("");selectFilter("ALL");}}>查看全部任务</button>}
        </div>
        :tasks.map(task=>{
          const pending=matches(task,"PENDING");
          return <article className="mobile-task" key={String(task.id)}>
            <div className="between"><span className="code">{String(task.task_no)}</span><Status value={task.status}/></div>
            <h2 className="title">{String(task.title)}</h2>
            <div className="meta">
              <span>{display(task.type,typeMap)}</span>
              <span><Clock3 size={14}/> {formatDate(task.due_at)}</span>
              {["HIGH","URGENT"].includes(String(task.priority))&&<span className={`tiny-tag priority-${String(task.priority).toLowerCase()}`}>{display(task.priority)}</span>}
              {Boolean(task.overdue_at)&&<span className="warn-text">已超时</span>}
            </div>
            <div className="mobile-task-foot">
              <span>执行人：{String(task.assignee_name)}</span>
              <Link href={`/m/tasks/${task.id}${filterQuery(filter)}`} className={`btn ${pending?"btn-primary":""}`}>
                {pending?"查看任务并处理":"查看任务详情"}<ArrowRight size={15}/>
              </Link>
            </div>
          </article>;
        })}
      {more&&<button type="button" className={`btn ${styles.more}`} disabled={busy} onClick={()=>reload(page+1)}>{busy?"正在加载…":error?"重试加载更多":"加载更多任务"}</button>}
      <div className="mobile-security-note"><ShieldCheck size={17}/> 任务进度和提交记录保存在工作台，请仅上传真实业务证据。</div>
    </PageFrame></main>
    <nav className="mobile-bottom" aria-label="任务导航">
      {tabs.map(item=><button type="button" key={item.filter} onClick={()=>selectFilter(item.filter)}
        aria-pressed={filter===item.filter} className={`mobile-tab ${filter===item.filter?"active":""}`}>
        <item.icon size={20}/>{item.label}
      </button>)}
    </nav>
  </div>;
}
