"use client";

import { useRef, useState, type FormEvent } from "react";
import { Building2, ClipboardCopy, Radio, Save } from "lucide-react";
import { api } from "@/lib/api";
import { Feedback, Field } from "./Ui";
import { Switch } from "./ui/switch";

export type AppProfile = {
  version: number; schemaReady: boolean; keyReady: boolean; credentialError: boolean;
  enabled: boolean; mediaEnabled: boolean; oauthEnabled: boolean; callbackEnabled: boolean;
  corpId: string; agentId: number; publicUrl: string;
  secretConfigured: boolean; callbackTokenConfigured: boolean; aesKeyConfigured: boolean;
};
type Capability = "enabled" | "mediaEnabled" | "callbackEnabled" | "oauthEnabled";
const capabilities: [Capability, string][] = [
  ["enabled", "发送应用消息"], ["mediaEnabled", "收发媒体"], ["callbackEnabled", "接收消息回调"], ["oauthEnabled", "企微登录"],
];
const emptySecrets = { secret: "", callbackToken: "", aesKey: "" };
type Diagnostic = { ok: boolean; message: string; agent_name?: string; errcode?: number };

export default function WecomGuide({ profile, onSaved }: { profile: AppProfile; onSaved: () => Promise<void> }) {
  const [draft, setDraft] = useState(profile);
  const [secrets, setSecrets] = useState(emptySecrets);
  const [agent, setAgent] = useState(profile.agentId ? String(profile.agentId) : "");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const locked = useRef(false);
  const needsApp = draft.enabled || draft.mediaEnabled || draft.oauthEnabled;
  const active = needsApp || draft.callbackEnabled;
  const needUrl = draft.oauthEnabled || draft.callbackEnabled;
  const sameIdentity = draft.corpId.trim() === profile.corpId && Number(agent) === profile.agentId;
  const dirty = draft.corpId !== profile.corpId || Number(agent) !== profile.agentId ||
    draft.publicUrl !== profile.publicUrl || capabilities.some(([key]) => draft[key] !== profile[key]) ||
    Object.values(secrets).some(Boolean);

  function change(patch: Partial<AppProfile>) {
    setDraft(current => ({ ...current, ...patch }));
    setError(""); setNotice(""); setDiagnostic(null);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (locked.current) return;
    locked.current = true; setBusy("save"); setError(""); setNotice(""); setDiagnostic(null);
    try {
      await api("settings/wecom-app", {
        method: "PUT",
        body: JSON.stringify({
          expectedVersion: profile.version, corpId: draft.corpId, agentId: Number(agent), publicUrl: draft.publicUrl,
          enabled: draft.enabled, mediaEnabled: draft.mediaEnabled, callbackEnabled: draft.callbackEnabled,
          oauthEnabled: draft.oauthEnabled, ...secrets,
        }),
      });
      setSecrets(emptySecrets);
      await onSaved();
    } catch (e) { setError((e as Error).message); }
    finally { locked.current = false; setBusy(null); }
  }
  async function diagnose() {
    if (locked.current) return;
    locked.current = true; setBusy("test"); setError(""); setNotice(""); setDiagnostic(null);
    try { setDiagnostic(await api<Diagnostic>("wecom/diagnose")); }
    catch (e) { setError((e as Error).message); }
    finally { locked.current = false; setBusy(null); }
  }
  function credential(field: keyof typeof emptySecrets, label: string, exists: boolean) {
    const retained = exists && sameIdentity;
    return <Field label={label} tip={retained ? "留空沿用现有密钥" : undefined}>
      <input type="password" autoComplete="new-password" value={secrets[field]} maxLength={field === "aesKey" ? 43 : 2048}
        required={!retained} placeholder={retained ? "已设置" : "输入" + label}
        onChange={e => { setSecrets({ ...secrets, [field]: e.target.value }); change({}); }}/>
    </Field>;
  }
  function copyAddress(label: string, path: string) {
    let origin = "";
    try { const u = new URL(draft.publicUrl); if (u.protocol === "https:" && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash) origin = u.origin; } catch {}
    if (!origin) return null;
    const url = origin + path;
    return <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm"><span>{label}</span><code className="break-all">{url}</code>
      <button type="button" className="btn btn-sm" aria-label={"复制" + label} onClick={async () => {
        try { await navigator.clipboard.writeText(url); setNotice(label + "已复制"); }
        catch { setError("请手动复制上方地址"); }
      }}><ClipboardCopy size={14}/></button></div>;
  }

  return <section className="panel settings-panel" aria-labelledby="settings-wecom">
    <div className="panel-head"><div><h2 className="panel-title" id="settings-wecom"><Building2 size={18}/> 企业微信自建应用</h2>
      <p className="panel-subtitle">选择应用需要的功能。在<a href="https://work.weixin.qq.com/wework_admin/frame#apps" target="_blank" rel="noreferrer" className="link-blue">企微管理后台</a>获取凭证。</p></div></div>
    <form className="panel-body" onSubmit={save}>
      <fieldset disabled={busy !== null || !profile.schemaReady} className="grid min-w-0 gap-4">
        <div className="flex flex-wrap gap-x-5 gap-y-3">
          {capabilities.map(([key, label]) => <label key={key} className="inline-flex items-center gap-2 text-sm">
            <Switch checked={draft[key]} onCheckedChange={checked => change({ [key]: checked })} aria-label={label}/>{label}
          </label>)}
        </div>
        {active && <div className="grid min-w-0 gap-x-4 sm:grid-cols-2">
          <Field label="企业 ID（CorpID）"><input value={draft.corpId} required maxLength={128} autoComplete="off" onChange={e => change({ corpId: e.target.value })}/></Field>
          {needsApp && <><Field label="应用 ID（AgentID）"><input type="text" inputMode="numeric" pattern="[1-9][0-9]*" required maxLength={10}
            value={agent} onChange={e => { setAgent(e.target.value); change({}); }}/></Field>
            {credential("secret", "应用 Secret", profile.secretConfigured)}</>}
          {needUrl && <Field label="公网 HTTPS 根地址"><input type="url" required maxLength={2048} value={draft.publicUrl}
            placeholder="https://work.example.com" onChange={e => change({ publicUrl: e.target.value })}/></Field>}
          {draft.callbackEnabled && <>{credential("callbackToken", "回调 Token", profile.callbackTokenConfigured)}
            {credential("aesKey", "EncodingAESKey", profile.aesKeyConfigured)}</>}
        </div>}
        {draft.enabled && !needUrl && <details className="minimum-group">
          <summary><b>工单详情链接（可选）</b></summary>
          <div className="minimum-items"><Field label="工单链接的公网 HTTPS 根地址" tip="用于在企业微信通知中打开工作台工单。">
            <input type="url" maxLength={2048} value={draft.publicUrl} placeholder="https://work.example.com" onChange={e => change({ publicUrl: e.target.value })}/>
          </Field></div>
        </details>}
        {draft.mediaEnabled && !draft.enabled && <p className="muted small">向成员发送图片、语音或视频还需开启「发送应用消息」。</p>}
        {draft.callbackEnabled && copyAddress("企微接收消息 URL", "/api/v1/wecom/callback")}
        {draft.oauthEnabled && copyAddress("登录回调 URL", "/api/auth/wecom/callback")}
        {profile.credentialError && <p className="form-alert error">已保存的凭据无法解密，请恢复原 SOCIALTASK_CONFIG_KEY 或在设置有效主密钥后重新录入相关密钥。</p>}
        {active && !profile.keyReady && !profile.credentialError && <p className="form-alert">录入新密钥前，请在 Web 部署环境设置 SOCIALTASK_CONFIG_KEY（32 字节随机数的 Base64）并重启 Web。已配置的环境密钥可继续使用。</p>}
        <div className="inline-actions">
          <button type="submit" className="btn btn-primary" disabled={!dirty}><Save size={15}/> {busy === "save" ? "正在保存…" : "保存应用配置"}</button>
          <button type="button" className="btn" onClick={diagnose} disabled={dirty || !profile.secretConfigured || !profile.corpId || !profile.agentId}>
            <Radio size={15}/> {busy === "test" ? "正在检测…" : "检测已保存凭证"}</button>
        </div>
      </fieldset>
      {!profile.schemaReady && <p className="form-alert error">部署管理员需先运行 20261204_wecom_app_settings.sql，才能从本页保存配置。</p>}
      <Feedback message={notice} error={error}/>
      {diagnostic && <p role="status" className={"form-alert " + (diagnostic.ok ? "success" : "error")}>
        {diagnostic.message}{diagnostic.agent_name && " · " + diagnostic.agent_name}{diagnostic.errcode !== undefined && " · " + diagnostic.errcode}
      </p>}
    </form>
  </section>;
}
