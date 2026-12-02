"use client";
import {PageFrame} from "@/components/DesignSystem";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {Bot,RefreshCcw,ShieldCheck,KeyRound,MessageCircle,Settings2,BrainCircuit,ExternalLink} from "lucide-react";
import Link from "next/link";
import {api} from "@/lib/api";
import {PageHeading,Feedback} from "@/components/Ui";
import LlmProfileEditor from "./LlmProfileEditor";
import WecomGuide from "@/components/WecomGuide";
type Check={id:string;label:string;enabled:boolean;configured:boolean;state:string;hint:string};
type Setup={public_url:string;callback_url:string;oauth_callback_url:string;trust_domain:string;env:{send:string[];callback:string[];oauth:string[];media:string[]}};
type Config={configuration_source:string;connection_tested:boolean;checks:Check[];wecom:{corp_id_configured:boolean;agent_id:number;secret_configured:boolean;callback_token_configured:boolean;encoding_aes_key_configured:boolean;public_https:boolean;retention_days:number;retention_valid:boolean};wecom_setup?:Setup;wecom_bot?:Check&{bot_id_configured:boolean;bridge_secret_configured:boolean;media_retention_configured:boolean;sla_reminders_enabled:boolean;daily_digest_enabled:boolean;daily_digest_hour:number;daily_digest_workdays_only:boolean;app_fallback_configured:boolean;bot_media_retention_days:number|null;members_without_bot_chat:number|null};attachments?:{pm_retention_days:number;content_retention_days:number;retention_valid:boolean};scheduler_enabled:boolean;followup_max_active_tasks:number;external_channels:{id:string;label:string;state:string;hint:string}[];model:{source:string;protocol:string;state:string;variables:string[]}};
const stateLabel:Record<string,string>={DISABLED:"未启用",CONFIGURED:"配置齐备（未联调）",INCOMPLETE:"配置不完整",NOT_CONNECTED:"未接入",EXTERNAL_CONFIGURATION:"宿主独立配置"};
const yn=(v:boolean)=>v?"已设置":"未设置";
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
export default function Settings(){
 const [data,setData]=useState<Config|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState("");
 const generation=useRef(0);
 async function load(){const id=++generation.current;setBusy(true);setError("");try{const r=await api<Config>("settings");if(generation.current===id)setData(r);}catch(e){if(generation.current===id){setData(null);setError((e as Error).message);}}finally{if(generation.current===id)setBusy(false);}}
 useEffect(()=>{void load();return()=>{generation.current++}},[]);
 return <PageFrame kind="settings" label="全局系统设置"><PageHeading eyebrow="SYSTEM / CONFIGURATION" title="全局系统设置" description="查看服务端实际配置、消息渠道授权边界及模型配置入口。" actions={<button type="button" className="btn" onClick={load} disabled={busy}><RefreshCcw size={15} className={busy?"spin":""}/> 重新检查</button>}/>
 <div className="info-note"><ShieldCheck size={16}/> 企微配置状态只执行本地检查，不请求企业微信；其密钥由部署环境注入。服务端模型可独立加密保存，只有明确确认的脱敏评审才调用模型。所有已保存密钥均不回显。</div>
 <Feedback error={error}/>{busy&&!data&&<p className="muted" role="status">正在读取配置…</p>}
 {data?.wecom_bot&&<ConfigurationPanel id="settings-bot" title="企业微信智能机器人" subtitle="长连接与工作台通知" icon={<Bot size={18}/>}>
   <ConfigCheck label={data.wecom_bot.label} hint={data.wecom_bot.hint} state={data.wecom_bot.state}/>
   <dl className="settings-facts">
     <div><dt>机器人开关 · WECOM_BOT_ENABLED</dt><dd>{data.wecom_bot.enabled?"开启":"关闭"}</dd></div>
     <div><dt>机器人 ID · WECOM_BOT_ID</dt><dd>{yn(data.wecom_bot.bot_id_configured)}</dd></div>
     <div><dt>桥接密钥 · WECOM_BOT_BRIDGE_SECRET</dt><dd>{data.wecom_bot.bridge_secret_configured?"已设置":"需设置至少 32 字符"}</dd></div>
     <div><dt>入站媒体原件留存</dt><dd>{data.wecom_bot.media_retention_configured?"已配置":"未配置"}</dd></div>
     <div><dt>机器人原件保留周期</dt><dd>{data.wecom_bot.bot_media_retention_days!=null?data.wecom_bot.bot_media_retention_days+" 天":"—"}</dd></div>
     <div><dt>向执行人发送 SLA 提醒</dt><dd>{data.wecom_bot.sla_reminders_enabled?"开启":"关闭"}</dd></div>
     <div><dt>每日待办汇总卡片</dt><dd>{data.wecom_bot.daily_digest_enabled?`开启（北京时间 ${data.wecom_bot.daily_digest_hour}:00 起${data.wecom_bot.daily_digest_workdays_only?" · 仅工作日":" · 每日"}）`:"关闭"}</dd></div>
     <div><dt>应用通道回落</dt><dd>{data.wecom_bot.app_fallback_configured?"已配置：未建聊成员走自建应用通知":"未配置：未建聊成员将收不到通知"}</dd></div>
     {data.wecom_bot.members_without_bot_chat!=null&&<div><dt>尚未与机器人单聊的成员</dt><dd>{data.wecom_bot.members_without_bot_chat} 人</dd></div>}
   </dl>
   <p className="muted small">在长连接进程配置机器人 Secret，并与工作台使用相同的机器人 ID 和桥接密钥。配置齐备后，从企微私聊机器人，再到会话收件箱核对收发。启用机器人时，内部群发和任务提醒优先通过已建立的成员单聊投递；未与机器人单聊的成员回落到自建应用通知（若已配置）。</p>
   <Link className="btn" href="/admin/messages">会话收件箱 <ExternalLink size={14}/></Link>
 </ConfigurationPanel>}
 {data?.wecom_setup&&<WecomGuide setup={data.wecom_setup} checks={data.checks} flags={{corpId:data.wecom.corp_id_configured,agentId:data.wecom.agent_id,secret:data.wecom.secret_configured,callbackToken:data.wecom.callback_token_configured,aes:data.wecom.encoding_aes_key_configured,https:data.wecom.public_https}}/>}
 {data&&<div className="settings-grid" aria-busy={busy}>
 <ConfigurationPanel id="settings-wecom" icon={<MessageCircle size={18}/>} title="企业微信自建应用" subtitle="出站、回调及 OAuth 独立启停">{data.checks.map(c=><ConfigCheck key={c.id} label={c.label} hint={c.hint} state={c.state}/>)}</ConfigurationPanel>
 <ConfigurationPanel id="settings-credentials" icon={<KeyRound size={18}/>} title="凭证与运行参数" subtitle="仅展示是否已配置"><dl className="settings-facts">{[["CorpID",yn(data.wecom.corp_id_configured)],["AgentID",data.wecom.agent_id||"未设置"],["Agent Secret",yn(data.wecom.secret_configured)],["Callback Token",yn(data.wecom.callback_token_configured)],["EncodingAESKey",yn(data.wecom.encoding_aes_key_configured)],["HTTPS 公网地址",data.wecom.public_https?"格式合法":"未满足"],["消息保留周期",data.wecom.retention_valid?data.wecom.retention_days+" 天":"配置不合法"],["私信截图保留周期",data.attachments?(data.attachments.retention_valid?data.attachments.pm_retention_days+" 天":"配置不合法"):"90 天"],["素材保留周期",data.attachments?(data.attachments.content_retention_days>0?data.attachments.content_retention_days+" 天":"长期保留"):"长期保留"],["自动调度",data.scheduler_enabled?"开启":"关闭"],["最大活跃回访工单",data.followup_max_active_tasks]].map(([k,v])=><div key={String(k)}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></ConfigurationPanel>
 <ConfigurationPanel id="settings-channels" icon={<Settings2 size={18}/>} title="外部渠道" subtitle="不同授权、不同身份空间">{data.external_channels.map(c=><ConfigCheck key={c.id} label={c.label} hint={c.hint} state={c.state}/>)}<div className="inline-actions"><Link className="btn" href="/admin/messages">企微工作台 <ExternalLink size={14}/></Link><Link className="btn" href="/admin/kf">微信客服 <ExternalLink size={14}/></Link></div></ConfigurationPanel>
 <ConfigurationPanel id="settings-host-llm" icon={<BrainCircuit size={18}/>} title="LLM 模型配置" subtitle="DSH 模型与 SocialTask 账号完全独立"><p>自定义模型在 DSH 宿主的 Models 配置；独立评审 CLI 支持 OpenAI Chat Completions 兼容协议。下面是宿主环境变量名称，而非服务端实际模型连接状态。</p><dl className="settings-facts">{data.model.variables.map(v=><div key={v}><dt className="code">{v}</dt><dd>宿主管理</dd></div>)}</dl><p className="muted small">默认关闭模型外发，人工批准后仅传脱敏字段结构。不上传工单、会话或客户信息。</p></ConfigurationPanel>
 <LlmProfileEditor/>
 </div>}</PageFrame>;
}
