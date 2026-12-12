"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {useRouter} from "next/navigation";
import {ArrowRight,Eye,EyeOff,ShieldCheck,Workflow,MessageSquare} from "lucide-react";
import {afterLoginPath,cardReturnPath} from "@/lib/login-return";
import {BrandMark,PageFrame} from "@/components/DesignSystem";
import {TechnologyArt} from "@/components/TechnologyArt";
import {Field,Feedback,SubmitButton} from "@/components/Ui";
import styles from "./LoginWorkspace.module.css";
export function LoginWorkspace(){
  const router=useRouter();const[username,setUsername]=useState("");const[password,setPassword]=useState("");const[busy,setBusy]=useState(false);const[error,setError]=useState("");
  const [wecom,setWecom]=useState(false),[wecomLink,setWecomLink]=useState("/api/auth/wecom/start");
  const autoStarted=useRef(false);
  const [visible,setVisible]=useState(false);
  const submitting=useRef(false);
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search),next=cardReturnPath(params.get("next"));
    const inside=/wxwork/i.test(navigator.userAgent);
    const link="/api/auth/wecom/start"+(next?"?next="+encodeURIComponent(next):"");
    setWecom(inside);setWecomLink(link);
    const failure=params.get("wecom_error");
    if(failure){
      setError(failure==="disabled"?"企业微信免密码登录未启用，请使用账号密码。":failure==="unbound"?"企业微信身份未获授权，请联系管理员检查人员及账号绑定。":failure==="invalid"?"授权已失效，请重新授权或使用账号密码。":"企业微信授权暂不可用，请重试或使用账号密码。");
    }else if(inside&&next&&!autoStarted.current){autoStarted.current=true;window.location.replace(link);}
  },[]);
  async function handleLogin(event:FormEvent){
    event.preventDefault();
    if(submitting.current||autoStarted.current)return;
    submitting.current=true;
    setBusy(true);setError("");setVisible(false);
    try{
    const r=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})});
    const data=await r.json();if(!r.ok)throw new Error(data.error||"登录失败");
    router.replace(afterLoginPath(new URLSearchParams(window.location.search).get("next"),data.user.role));router.refresh();
    }catch(e){
      submitting.current=false;
      setError((e as Error).message);setBusy(false);
    }
  }
  return <div className={`login-page ${styles.page}`}><div className="login-hero">
    <TechnologyArt/>
    <div className="brand"><BrandMark/><div><b>SocialTask SCRM</b><small>3COOL · 企业私域协同</small></div></div>
    <div><div className="eyebrow">3COOL · OPERATIONS WORKSPACE</div><h1>让协作有记录，<br/>让工单有下文。</h1><p>同步企微组织与客户，在同一个工作台派发工单、回复来信，追踪办理进度和 SLA。</p><div className="hero-steps"><span><Workflow size={14}/> 流程化工单</span><span><MessageSquare size={14}/> 企业微信通知</span><span><ShieldCheck size={14}/> 权限与审计</span></div></div>
  </div><div className="login-form-side"><PageFrame kind="form" label="登录工作区"><form className="login-box" onSubmit={handleLogin}>
    <div className="login-brand-mobile"><BrandMark/><span><b>SocialTask SCRM</b><small>3COOL · 企业私域协同</small></span></div><div className="eyebrow blue">安全工作区 / SIGN IN</div><h2>登录工作空间</h2>
    <Field label="登录账号"><input required readOnly={busy} autoCapitalize="none" spellCheck={false} autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} placeholder="请输入账号"/></Field>
    <Field label="登录密码">
      <input required readOnly={busy} type={visible?"text":"password"} autoCapitalize="none" spellCheck={false} autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="请输入密码"/>
      <button className={styles.toggle} type="button" aria-label={visible?"隐藏密码":"显示密码"} disabled={busy} onMouseDown={e=>e.preventDefault()} onClick={()=>setVisible(v=>!v)}>
        {visible?<EyeOff size={19} aria-hidden="true"/>:<Eye size={19} aria-hidden="true"/>}
      </button>
    </Field>
    <Feedback error={error}/><SubmitButton busy={busy}>登录系统 <ArrowRight size={17}/></SubmitButton>
    {wecom&&<div className="inline-actions"><a className="btn" href={wecomLink}>企业微信免密码登录 <ArrowRight size={16}/></a></div>}
    <div className="login-footer">3COOL · SocialTask SCRM · 企业内部使用</div>
  </form></PageFrame></div></div>;
}
