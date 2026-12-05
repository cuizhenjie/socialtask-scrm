"use client";
import { useState, type FormEvent } from "react";
import { ExternalLink, Pencil, Plus, ShieldCheck } from "lucide-react";
import { api, type RecordRow, jsonPost } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Feedback, Field, Modal, SubmitButton, Table } from "./Ui";

const channels: Record<string, string> = { douyin: "抖音", xiaohongshu: "小红书", kuaishou: "快手", bilibili: "哔哩哔哩", weibo: "微博", wechat_channels: "微信视频号" };
// 企微画像由通讯录同步写入，不开放手动添加，这里只补中文名称。
const syncedChannels: Record<string, string> = { wecom: "企业微信" };
const platformLabel = (platform: unknown) => channels[String(platform)] || syncedChannels[String(platform)] || String(platform);
const empty = { platform: "douyin", externalUid: "", nickname: "", avatarUrl: "", profileUrl: "" };

/** 人工核验身份前先确认并留痕：核验依据随请求写入审计日志；用户取消或未填依据时不执行。 */
export function askIdentityVerification(customer: RecordRow): string | null {
  if (!confirm(`确认已人工核对「${String(customer.nickname)}」的身份凭证？核验后该客户标记为已核验。`)) return null;
  const basis = prompt("请输入核验依据（必填，写入审计记录），例如：客户私信回复的订单号后四位，或已与其主页 UID 比对一致");
  if (basis === null) return null;
  if (!basis.trim()) { alert("核验依据不能为空，未执行核验"); return null; }
  return basis.trim();
}
export function CustomerProfiles({ customer, onChange }: {customer: RecordRow; onChange: (customer: RecordRow) => void}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(empty);
  const [custom, setCustom] = useState("");
  const action = useAction();
  const profiles = (customer.channel_profiles || []) as RecordRow[];
  const history = (customer.channel_profile_history || []) as RecordRow[];
  function edit(profile?: RecordRow) {
    action.reset();
    setEditing(Boolean(profile));
    const platform = String(profile?.platform || "douyin");
    setCustom(platform in channels ? "" : platform);
    setForm({ platform: platform in channels ? platform : "other", externalUid: String(profile?.external_uid || ""), nickname: String(profile?.nickname || ""),
      avatarUrl: String(profile?.avatar_url || ""), profileUrl: String(profile?.profile_url || "") });
    setOpen(true);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const platform = form.platform === "other" ? custom.trim() : form.platform;
    const value = await action.run(async () => {
      if (!editing && profiles.some(row => row.platform === platform)) throw new Error("该客户已有此渠道资料，请编辑已有记录");
      return api<RecordRow>(`customers/${customer.id}/channel-profiles/${platform}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form),
      });
    }, "客户画像已保存");
    if (value) { onChange(value); setOpen(false); }
  }
  const contact = customer.wecom_contact as RecordRow | null;
  const followers = (customer.wecom_followers || []) as RecordRow[];
  return <>
    {contact && <><h3 className="section-label">企微客户关系</h3>
      <p className="small">{String(contact.name)} · {String(contact.external_userid)} · {contact.active ? "当前可见" : "已移出可见范围"}{contact.company ? " · " + String(contact.company) : ""}</p>
      <Table head={["跟进成员","企微 UserID","客户备注","关系状态"]} rows={followers.map(row=>[
        String(row.name || row.userid),String(row.userid),String(row.remark || "—"),row.active ? "当前跟进" : "历史关系",
      ])}/></>}
    <h3 className="section-label">公域渠道画像</h3>
    {profiles.length ? <Table head={["渠道","头像 / 昵称","渠道 ID","主页","操作"]} rows={profiles.map(row => [
      platformLabel(row.platform),
      <span key="nick" className="inline-actions">{row.avatar_url ? <img src={String(row.avatar_url)} alt="" width={30} height={30} loading="lazy" referrerPolicy="no-referrer" style={{borderRadius:"50%",objectFit:"cover"}}/> : null}{String(row.nickname || "—")}</span>,
      String(row.external_uid || "—"),
      row.profile_url ? <a key="profile" className="link-blue" target="_blank" rel="noopener noreferrer" href={String(row.profile_url)}>查看主页 <ExternalLink size={12}/></a> : "—",
      <button key="edit" className="btn-link" onClick={()=>edit(row)}><Pencil size={13}/>编辑</button>,
    ])}/> : <p className="muted">尚未补充渠道资料。</p>}
    {customer.status !== "MERGED" && <button className="btn btn-sm" onClick={()=>edit()}><Plus size={14}/>添加渠道画像</button>}
    {history.length>0&&<details><summary>已合并的渠道资料（{history.length}）</summary>
      <Table head={["来源档案","渠道","昵称 / 渠道 ID","主页","头像"]} rows={history.map(row=>[
        <a key="source" className="link-blue" href={`/admin/customers/${row.source_customer_id}`}>#{String(row.source_customer_id)}</a>,
        platformLabel(row.platform), String(row.nickname||"—")+" / "+String(row.external_uid||"—"),
        row.profile_url?<a key="url" href={String(row.profile_url)} target="_blank" rel="noopener noreferrer">主页</a>:"—",
        row.avatar_url?<a key="avatar" href={String(row.avatar_url)} target="_blank" rel="noopener noreferrer">头像</a>:"—",
      ])}/></details>}
    {!open && <Feedback message={action.message}/>}
    {open && <Modal title={editing ? "编辑渠道画像" : "添加渠道画像"} onClose={()=>setOpen(false)}><form onSubmit={save}>
      <Field label="公域渠道"><select disabled={editing} value={form.platform} onChange={e=>setForm({...form,platform:e.target.value})}>
        {Object.entries(channels).map(([key,name])=><option key={key} value={key}>{name}</option>)}<option value="other">其他渠道</option>
      </select></Field>
      {form.platform === "other" && <Field label="渠道标识" tip="使用小写英文字母、数字、下划线或短横线"><input required disabled={editing} pattern="[a-z][a-z0-9_\-]{0,31}" value={custom} onChange={e=>setCustom(e.target.value)}/></Field>}
      <div className="form-grid">
        <Field label="渠道 ID"><input maxLength={160} value={form.externalUid} onChange={e=>setForm({...form,externalUid:e.target.value})}/></Field>
        <Field label="渠道昵称"><input maxLength={160} value={form.nickname} onChange={e=>setForm({...form,nickname:e.target.value})}/></Field>
      </div>
      <Field label="头像链接"><input type="url" placeholder="https://" value={form.avatarUrl} onChange={e=>setForm({...form,avatarUrl:e.target.value})}/></Field>
      <Field label="主页链接"><input type="url" placeholder="https://" value={form.profileUrl} onChange={e=>setForm({...form,profileUrl:e.target.value})}/></Field>
      <Feedback error={action.error}/><div className="form-actions"><SubmitButton busy={action.busy}>保存画像</SubmitButton></div>
    </form></Modal>}
  </>;
}

export function CustomerContactPermission({customer,onChange}: {customer:RecordRow;onChange:(value:RecordRow)=>void}) {
  const [open,setOpen]=useState(false);
  const [allowed,setAllowed]=useState(false);
  const [reason,setReason]=useState("");
  const action=useAction();
  async function save(event:FormEvent) {
    event.preventDefault();
    const value=await action.run(()=>jsonPost<RecordRow>(`customers/${customer.id}/contact-permission`,{contactAllowed:allowed,consentBasis:reason}),"联系授权已保存");
    if (value) { onChange(value);setOpen(false); }
  }
  return <><button className="btn" disabled={Boolean(customer.do_not_contact)||customer.status==="MERGED"} onClick={()=>{
    action.reset();setAllowed(Boolean(customer.contact_allowed));setReason(String(customer.consent_basis||""));setOpen(true);
  }}><ShieldCheck size={14}/>联系授权</button>
  {open&&<Modal title="客户联系授权" onClose={()=>setOpen(false)}><form onSubmit={save}>
    <label className="check-line"><input type="checkbox" checked={allowed} onChange={e=>setAllowed(e.target.checked)}/>客户已允许联系</label>
    <Field label="联系依据"><textarea required={allowed} minLength={allowed?4:undefined} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></Field>
    <Feedback error={action.error}/><SubmitButton busy={action.busy}>保存授权</SubmitButton>
  </form></Modal>}</>;
}
