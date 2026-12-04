"use client";
import {PageFrame} from "@/components/DesignSystem";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {Bot,RefreshCcw,Settings2,BrainCircuit,ExternalLink,Copy,Check} from "lucide-react";
import Link from "next/link";
import {api,typeMap} from "@/lib/api";
import {PageHeading,Feedback} from "@/components/Ui";
import LlmProfileEditor from "./LlmProfileEditor";
import WecomGuide, { type AppProfile } from "@/components/WecomGuide";
type Check={id:string;label:string;enabled:boolean;configured:boolean;state:string;hint:string};
type Setup={public_url:string;callback_url:string;oauth_callback_url:string;trust_domain:string;env:{send:string[];callback:string[];oauth:string[];media:string[]}};
type Requirement={env:string;label:string;level:"required"|"optional"|"other";configured:boolean|null;owner:"web"|"worker"|"both"};
type MinimumGroup={id:string;label:string;active:boolean;items:Requirement[]};
type MinimumSet={modes:string[];missing:number;groups:MinimumGroup[]};
type WorkerStatus={state:"ONLINE"|"OFFLINE"|"NEVER";worker_id:string|null;connected:boolean;last_seen_at:string|null;last_claim_at:string|null;last_error:string|null};
type Config={wecom_app:AppProfile;configuration_source:string;connection_tested:boolean;checks:Check[];wecom:{corp_id_configured:boolean;agent_id:number;secret_configured:boolean;callback_token_configured:boolean;encoding_aes_key_configured:boolean;public_https:boolean;retention_days:number;retention_valid:boolean};wecom_setup?:Setup;wecom_bot?:Check&{bot_id_configured:boolean;bridge_secret_configured:boolean;media_retention_configured:boolean;sla_reminders_enabled:boolean;daily_digest_enabled:boolean;daily_digest_hour:number;daily_digest_workdays_only:boolean;app_fallback_configured:boolean;bot_media_retention_days:number|null;members_without_bot_chat:number|null;worker_secret_in_web:boolean;card_task_types:string[];worker:WorkerStatus|null};attachments?:{pm_retention_days:number;content_retention_days:number;retention_valid:boolean};scheduler_enabled:boolean;followup_max_active_tasks:number;external_channels:{id:string;label:string;state:string;hint:string}[];model:{source:string;protocol:string;state:string;variables:string[]};minimum_set?:MinimumSet};
const stateLabel:Record<string,string>={DISABLED:"未启用",CONFIGURED:"Web 配置齐备",INCOMPLETE:"配置不完整",NOT_CONNECTED:"未接入",EXTERNAL_CONFIGURATION:"宿主独立配置"};
const levelLabel:Record<Requirement["level"],string>={required:"本通道必需",optional:"本通道可选",other:"其他通道"};
const ownerLabel:Record<Requirement["owner"],string>={web:"Web",worker:"Worker",both:"Web + Worker"};
const yn=(v:boolean)=>v?"已设置":"未设置";
const fmtTime=(value:unknown)=>{if(!value)return "—";const date=new Date(String(value));return Number.isFinite(date.getTime())?date.toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}):"—"};
const cardTypeLabel=(type:string)=>!type||type==="ALL"?"全部任务类型":typeMap[type]||type;
function ConfigurationPanel({id,title,subtitle,icon,children}:{id:string;title:string;subtitle:string;icon:ReactNode;children:ReactNode}){
 return <section className="panel settings-panel" aria-labelledby={id}>
  <div className="panel-head"><div><h2 className="panel-title" id={id}>{icon} {title}</h2><div className="panel-subtitle">{subtitle}</div></div></div>
  <div className="panel-body">{children}</div>
 </section>;
}
function ConfigCheck({label,hint,state}:{label:string;hint:string;state:string}){
 const tone=state==="CONFIGURED"?"pill-green":state==="INCOMPLETE"?"pill-orange":"pill-gray";
 return <div className="settings-check"><div><b>{label}</b><small>{hint}</small></div><span className={`pill ${tone}`}>{stateLabel[state]||state}</span></div>;
}
function CopyEnv({value}:{value:string}){
 const [copied,setCopied]=useState(false);
 async function copy(){
  try{await navigator.clipboard.writeText(value);setCopied(true);setTimeout(()=>setCopied(false),1500);}catch{setCopied(false);}
 }
 return <button type="button" className="btn btn-sm" onClick={copy} aria-label={`复制 ${value}`}>{copied?<><Check size={13}/> 已复制</>:<><Copy size={13}/> 复制</>}</button>;
}
function MinimumSetPanel({data}:{data:MinimumSet}){
 return <section className="panel settings-panel" aria-labelledby="settings-minimum">
  <div className="panel-head"><div><h2 className="panel-title" id="settings-minimum"><Settings2 size={18}/> 通道环境变量</h2><div className="panel-subtitle">按已启用的功能统计 Web 端缺项。机器人 Secret 由 Worker 配置，认证结果见机器人面板。</div></div>
   <div className="minimum-badges">
    <span className={`pill ${data.modes.length?"pill-blue":"pill-gray"}`}>{data.modes.length?`当前模式：${data.modes.join(" + ")}`:"尚未启用任何通道"}</span>
    {data.modes.length>0&&<span className={`pill ${data.missing?"pill-orange":"pill-green"}`}>{data.missing?`Web 缺 ${data.missing} 项`:"Web 必需项已齐备"}</span>}
   </div>
  </div>
  <div className="panel-body minimum-set">
   {data.groups.map(group=>{
    const missing=group.items.filter(item=>item.level==="required"&&item.configured===false).length;
    return <details className="minimum-group" key={group.id} open={group.active}>
     <summary><b>{group.label}</b><span className={`pill ${group.active?"pill-blue":"pill-gray"}`}>{group.active?"当前模式":"未启用"}</span>{group.active&&missing>0&&<span className="pill pill-orange">缺 {missing} 项</span>}</summary>
     <div className="minimum-items">
      {group.items.map(item=><div className="minimum-item" key={`${group.id}:${item.env}`}>
       <code>{item.env}</code><span className="minimum-label">{item.label} · {ownerLabel[item.owner]}</span>
       <span className={`pill ${item.level==="required"?"pill-blue":item.level==="optional"?"pill-gray":"pill-purple"}`}>{levelLabel[item.level]}</span>
       <span className={`pill ${item.configured===null?"pill-gray":item.configured?"pill-green":group.active&&item.level==="required"?"pill-orange":"pill-gray"}`}>{item.configured===null?"由 Worker 确认":item.configured?"已设置":"未设置"}</span>
      </div>)}
     </div>
    </details>;
   })}
  </div>
 </section>;
}
function WorkerState({worker}:{worker:WorkerStatus|null|undefined}){
 if(!worker)return <span className="pill pill-gray">状态未知（迁移未应用）</span>;
 if(worker.state==="NEVER")return <span className="pill pill-gray">从未连接</span>;
 if(worker.state==="ONLINE")return <span className="pill pill-green">在线{worker.connected?" · 长连接已认证":" · 等待认证"}</span>;
 return <span className="pill pill-orange">离线</span>;
}
export default function Settings(){
 const [data,setData]=useState<Config|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState("");
 const [saved,setSaved]=useState("");
 const generation=useRef(0);
 async function load(afterSave=false){const id=++generation.current;setBusy(true);setError("");try{const r=await api<Config>("settings");if(generation.current===id){setData(r);setSaved(afterSave?"应用配置已保存，并已重新读取。":"");}}catch(e){if(generation.current===id){setError((afterSave?"配置已提交，重新读取失败，请点击重新检查。":"")+(e as Error).message);}}finally{if(generation.current===id)setBusy(false);}}
 useEffect(()=>{void load();return()=>{generation.current++}},[]);
 return <PageFrame kind="settings" label="全局系统设置"><PageHeading eyebrow="SYSTEM / CONFIGURATION" title="全局系统设置" description="管理企业微信应用、消息通道及模型配置。" actions={<button type="button" className="btn" onClick={()=>void load()} disabled={busy}><RefreshCcw size={15} className={busy?"spin":""}/> 重新检查</button>}/>
 <Feedback error={error} message={saved}/>{busy&&!data&&<p className="muted" role="status">正在读取配置…</p>}
 {data?.wecom_app&&<WecomGuide key={data.wecom_app.version} profile={data.wecom_app} onSaved={()=>load(true)}/>}
 <details className="minimum-group mt-4"><summary><b>智能机器人与部署诊断</b></summary>
 {data?.wecom_bot&&<ConfigurationPanel id="settings-bot" title="企业微信智能机器人" subtitle="只配置智能机器人即可使用机器人单聊、群聊、工单和成员通知。工作台可继续用本地账号登录。" icon={<Bot size={18}/>}>
   <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm">
    <li>在企微管理后台为智能机器人选择 API 长连接，取得 Bot ID 与机器人 Secret。</li>
    <li>Web 和 Worker 都设置 <code>WECOM_BOT_ENABLED=true</code>、相同的 <code>WECOM_BOT_ID</code> 和至少 32 字符的 <code>WECOM_BOT_BRIDGE_SECRET</code>。仅在 Worker 设置 <code>WECOM_BOT_SECRET</code>，保持 Worker 运行，确认下方显示「在线 · 长连接已认证」。</li>
    <li>在<Link className="link-blue" href="/admin/people">人员与账号</Link>中将成员的企微 UserID 绑定到启用的人员和账号。让成员先与机器人单聊一次，即可向该成员推送任务通知。</li>
   </ol>
   <ConfigCheck label={data.wecom_bot.label} hint={data.wecom_bot.hint} state={data.wecom_bot.state}/>
   <dl className="settings-facts">
     <div><dt>机器人开关 · WECOM_BOT_ENABLED</dt><dd>{data.wecom_bot.enabled?"开启":"关闭"}</dd></div>
     <div><dt>机器人 ID · WECOM_BOT_ID</dt><dd>{yn(data.wecom_bot.bot_id_configured)}</dd></div>
     <div><dt>桥接密钥 · WECOM_BOT_BRIDGE_SECRET</dt><dd>{data.wecom_bot.bridge_secret_configured?"已设置":"需设置至少 32 字符"}</dd></div>
     <div><dt>Worker 在线状态</dt><dd><WorkerState worker={data.wecom_bot.worker}/></dd></div>
     <div><dt>最近心跳</dt><dd>{fmtTime(data.wecom_bot.worker?.last_seen_at)}</dd></div>
     <div><dt>最近领取投递</dt><dd>{fmtTime(data.wecom_bot.worker?.last_claim_at)}</dd></div>
     <div><dt>最近失败原因</dt><dd>{data.wecom_bot.worker?.last_error||"—"}</dd></div>
     <div><dt>卡片通知范围 · WECOM_BOT_CARD_TASK_TYPES</dt><dd>{data.wecom_bot.card_task_types.map(cardTypeLabel).join("、")||"仅服务工单"}</dd></div>
     <div><dt>入站媒体原件留存</dt><dd>{data.wecom_bot.media_retention_configured?"已配置":"未配置"}</dd></div>
     <div><dt>机器人原件保留周期</dt><dd>{data.wecom_bot.bot_media_retention_days!=null?data.wecom_bot.bot_media_retention_days+" 天":"—"}</dd></div>
     <div><dt>向执行人发送 SLA 提醒</dt><dd>{data.wecom_bot.sla_reminders_enabled?"开启":"关闭"}</dd></div>
     <div><dt>每日待办汇总卡片</dt><dd>{data.wecom_bot.daily_digest_enabled?`开启（北京时间 ${data.wecom_bot.daily_digest_hour}:00 起${data.wecom_bot.daily_digest_workdays_only?" · 仅工作日":" · 每日"}）`:"关闭"}</dd></div>
     <div><dt>尚未建立机器人单聊时</dt><dd>{data.wecom_bot.app_fallback_configured?"通过自建应用向符合条件的成员发送通知":"需先与机器人单聊，才能接收主动通知"}</dd></div>
     {data.wecom_bot.members_without_bot_chat!=null&&<div><dt>尚未与机器人单聊的成员</dt><dd>{data.wecom_bot.members_without_bot_chat} 人</dd></div>}
   </dl>
   {data.wecom_bot.worker_secret_in_web&&<p className="warn-text small">当前 Web 环境检测到 WECOM_BOT_SECRET。请将机器人 Secret 仅保留在 Worker。</p>}
   {(!data.wecom_bot.sla_reminders_enabled||!data.wecom_bot.daily_digest_enabled)&&<details className="minimum-group mb-3">
    <summary><b>SLA 提醒与每日待办汇总（可选）</b></summary>
    <div className="minimum-items"><p className="small">要增加以下定时提醒，在 Web 部署环境中开启对应开关、启用调度并重启服务。</p>
     <div className="env-copy-list">
      {!data.wecom_bot.sla_reminders_enabled&&<div><code>WECOM_SLA_REMINDERS_ENABLED=true</code><CopyEnv value="WECOM_SLA_REMINDERS_ENABLED=true"/></div>}
      {!data.wecom_bot.daily_digest_enabled&&<div><code>WECOM_DAILY_DIGEST_ENABLED=true</code><CopyEnv value="WECOM_DAILY_DIGEST_ENABLED=true"/></div>}
     </div>
    </div>
   </details>}
   <Link className="btn" href="/admin/messages">会话收件箱 <ExternalLink size={14}/></Link>
 </ConfigurationPanel>}
 {data?.minimum_set&&<MinimumSetPanel data={data.minimum_set}/>}
 {data&&<div className="settings-grid" aria-busy={busy}>
 <ConfigurationPanel id="settings-runtime" icon={<Settings2 size={18}/>} title="运行参数" subtitle="消息与附件保留周期、任务调度"><dl className="settings-facts">{[["消息保留周期",data.wecom.retention_valid?data.wecom.retention_days+" 天":"配置不合法"],["私信截图保留周期",data.attachments?(data.attachments.retention_valid?data.attachments.pm_retention_days+" 天":"配置不合法"):"90 天"],["素材保留周期",data.attachments?(data.attachments.content_retention_days>0?data.attachments.content_retention_days+" 天":"长期保留"):"长期保留"],["自动调度",data.scheduler_enabled?"开启":"关闭"],["最大活跃回访工单",data.followup_max_active_tasks]].map(([k,v])=><div key={String(k)}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></ConfigurationPanel>
 <ConfigurationPanel id="settings-channels" icon={<Settings2 size={18}/>} title="外部渠道" subtitle="不同授权、不同身份空间">{data.external_channels.map(c=><ConfigCheck key={c.id} label={c.label} hint={c.hint} state={c.state}/>)}<div className="inline-actions"><Link className="btn" href="/admin/messages">企微工作台 <ExternalLink size={14}/></Link><Link className="btn" href="/admin/kf">微信客服 <ExternalLink size={14}/></Link></div></ConfigurationPanel>
 </div>}
 </details>
 {data&&<details className="minimum-group mt-3"><summary><b>模型服务设置</b></summary><div className="settings-grid" aria-busy={busy}>
 <ConfigurationPanel id="settings-host-llm" icon={<BrainCircuit size={18}/>} title="LLM 模型配置" subtitle="DSH 模型与 SocialTask 账号完全独立"><p>自定义模型在 DSH 宿主的 Models 配置；独立评审 CLI 支持 OpenAI Chat Completions 兼容协议。下面是宿主环境变量名称，而非服务端实际模型连接状态。</p><dl className="settings-facts">{data.model.variables.map(v=><div key={v}><dt className="code">{v}</dt><dd>宿主管理</dd></div>)}</dl><p className="muted small">默认关闭模型外发，人工批准后仅传脱敏字段结构。不上传工单、会话或客户信息。</p></ConfigurationPanel>
 <LlmProfileEditor/>
 </div></details>}</PageFrame>;
}
