"use client";
import {useState} from "react";
import {CheckCircle2,Circle,ClipboardCopy,ExternalLink,PlayCircle} from "lucide-react";
import {api} from "@/lib/api";

type Setup={public_url:string;callback_url:string;oauth_callback_url:string;trust_domain:string;env:{send:string[];callback:string[];oauth:string[];media:string[]}};
type Check={id:string;state:string};
type Flags={corpId:boolean;agentId:number;secret:boolean;callbackToken:boolean;aes:boolean;https:boolean};
type Diagnose={ok:boolean;state:string;message:string;errcode?:number;agent_name?:string};

const ADMIN_APPS="https://work.weixin.qq.com/wework_admin/frame#apps";
const ADMIN_CORP="https://work.weixin.qq.com/wework_admin/frame#profile";

export default function WecomGuide({setup,checks,flags}:{setup:Setup;checks:Check[];flags:Flags}){
 const [busy,setBusy]=useState(false);
 const [result,setResult]=useState<Diagnose|null>(null);
 const [error,setError]=useState("");
 const [copied,setCopied]=useState("");
 const state=(id:string)=>checks.find(c=>c.id===id)?.state??"DISABLED";
 const done=(id:string)=>state(id)==="CONFIGURED";
 async function copy(text:string,label:string){
  if(!text)return;
  try{await navigator.clipboard.writeText(text);setCopied(label);setTimeout(()=>setCopied(""),1600);}catch{setError("复制失败，请手动选择文本");}
 }
 async function diagnose(){
  setBusy(true);setError("");setResult(null);
  try{setResult(await api<Diagnose>("wecom/diagnose"));}
  catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }
 function Env({list}:{list:string[]}){
  return <div className="inline-actions">{list.map(name=><button type="button" key={name} className="btn btn-sm" onClick={()=>copy(name,name)} title="复制环境变量名"><span className="code">{name}</span>{copied===name?" 已复制":""}</button>)}</div>;
 }
 return <section className="panel settings-panel">
  <div className="panel-head"><div><div className="panel-title"><ExternalLink size={18}/> 企业微信接入向导</div><div className="panel-subtitle">对照企微管理后台逐项开通；凭证只写入部署环境变量</div></div><span className={"pill "+(done("app_send")&&done("app_callback")?"pill-green":done("app_send")||done("app_callback")?"pill-orange":"pill-gray")}>{done("app_send")&&done("app_callback")?"发送与回调已就绪":done("app_send")?"仅发送就绪":"未开始"}</span></div>
  <div className="panel-body">
   <p className="muted small">在 <a href={ADMIN_APPS} target="_blank" rel="noreferrer">企业微信管理后台 · 应用管理</a> 创建「自建应用」，按下表把值写入 Coze 项目环境变量（项目设置 → 环境变量），保存后重新部署生效。下方变量名可直接点击复制。</p>
   <div className="record-card">
    <b>第 1 步 · 创建自建应用并填写基础凭证</b>
    <p className="small">CorpID 在 <a href={ADMIN_CORP} target="_blank" rel="noreferrer">我的企业 → 企业信息</a>；AgentID 与 Secret 在应用详情页「查看 Secret」（Secret 只显示一次）。</p>
    <dl className="settings-facts">
     <div><dt>CorpID</dt><dd>{flags.corpId?<span className="pill pill-green">已设置</span>:<span className="pill pill-orange">未设置</span>}</dd></div>
     <div><dt>AgentID</dt><dd>{flags.agentId>0?flags.agentId:<span className="pill pill-orange">未设置</span>}</dd></div>
     <div><dt>Agent Secret</dt><dd>{flags.secret?<span className="pill pill-green">已设置</span>:<span className="pill pill-orange">未设置</span>}</dd></div>
    </dl>
    <Env list={setup.env.send}/>
   </div>
   <div className="record-card">
    <b>第 2 步 · 接收消息回调 {done("app_callback")?<span className="pill pill-green">已就绪</span>:<span className="pill pill-orange">待配置</span>}</b>
    <p className="small">应用详情 → 接收消息 → 设置 API 接收。回调 URL 填下方地址；Token 与 EncodingAESKey 在企微页面随机生成后原样写入环境变量。保存时企微会立即请求该 URL，需先让配置在线上生效。</p>
    <dl className="settings-facts">
     <div><dt>回调 URL</dt><dd>{setup.callback_url?<button type="button" className="btn btn-sm" onClick={()=>copy(setup.callback_url,"callback")}><ClipboardCopy size={13}/> {setup.callback_url}{copied==="callback"?" · 已复制":""}</button>:<span className="muted">需先配置 https 的 APP_PUBLIC_URL</span>}</dd></div>
     <div><dt>Callback Token</dt><dd>{flags.callbackToken?"已设置":"未设置"}</dd></div>
     <div><dt>EncodingAESKey</dt><dd>{flags.aes?"已设置（43 位）":"未设置"}</dd></div>
    </dl>
    <Env list={setup.env.callback}/>
   </div>
   <div className="record-card">
    <b>第 3 步 · 网页授权与 OAuth 登录 {done("app_oauth")?<span className="pill pill-green">已就绪</span>:<span className="pill pill-orange">按需开启</span>}</b>
    <p className="small">应用详情 → 网页授权及 JS-SDK → 可信域名填 <span className="code">{setup.trust_domain||"（需先配置 APP_PUBLIC_URL）"}</span>（不带协议）；OAuth 回调固定为 <span className="code">/api/auth/wecom/callback</span>。开启后可用企微扫码登录工作台。</p>
    <dl className="settings-facts">
     <div><dt>OAuth 回调</dt><dd>{setup.oauth_callback_url?<button type="button" className="btn btn-sm" onClick={()=>copy(setup.oauth_callback_url,"oauth")}><ClipboardCopy size={13}/> {setup.oauth_callback_url}{copied==="oauth"?" · 已复制":""}</button>:"—"}</dd></div>
    </dl>
    <Env list={setup.env.oauth}/>
   </div>
   <div className="record-card">
    <b>第 4 步 · 可信 IP 与媒体能力</b>
    <p className="small">调用企微接口报 60020 时，在应用详情 → 企业可信 IP 添加服务器出口 IP；发送图片/语音前再开启媒体开关，未授权环境请保持关闭。</p>
    <Env list={setup.env.media}/>
   </div>
   <div className="record-card">
    <b>第 5 步 · 连通检测</b>
    <p className="small">调用企微 <span className="code">gettoken</span> 与 <span className="code">agent/get</span>，只返回结果码，不回显 Token/Secret。</p>
    <div className="inline-actions"><button type="button" className="btn btn-primary" onClick={diagnose} disabled={busy}><PlayCircle size={15}/> {busy?"检测中…":"运行连通检测"}</button></div>
    {error&&<p className="form-alert error" role="alert">{error}</p>}
    {result&&<div className={"form-alert "+(result.ok?"success":"error")} role="status">
     {result.ok?<CheckCircle2 size={15}/>:<Circle size={15}/>} {result.message}
     {result.ok&&result.agent_name?<span className="muted"> · 应用：{result.agent_name}</span>:null}
     {typeof result.errcode==="number"?<span className="muted"> · errcode {result.errcode}</span>:null}
    </div>}
   </div>
  </div>
 </section>;
}
