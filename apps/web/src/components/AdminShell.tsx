"use client";
import {useEffect,useState,type ReactNode} from "react";
import {usePathname,useRouter} from "next/navigation";
import Link from "next/link";
import {LayoutDashboard,UsersRound,ClipboardList,Clapperboard,MessageSquareText,ContactRound,Mail,Shield,Timer,BarChart3,PanelLeftClose,PanelLeftOpen,LogOut,Menu,ChevronRight,X,Settings} from "lucide-react";
import {BrandMark} from "./DesignSystem";
import {AuthGate} from "./AuthGate";
const groups=[
  {title:"客户运营",items:[{href:"/admin",label:"客户与工单看板",icon:LayoutDashboard},{href:"/admin/customers",label:"客户档案",icon:ContactRound},{href:"/admin/people",label:"企微组织架构",icon:UsersRound},{href:"/admin/kf",label:"微信客服会话",icon:MessageSquareText},{href:"/admin/messages",label:"企微内部消息",icon:Mail}]},
  {title:"工单管理",items:[{href:"/admin/tasks",label:"工单中心",icon:ClipboardList},{href:"/admin/sla",label:"SLA 提醒策略",icon:Timer},{href:"/admin/reports",label:"工单统计",icon:BarChart3},{href:"/admin/ticket-templates",label:"工单模板",icon:ClipboardList}]},
  {title:"内部数据治理",items:[{href:"/admin/works",label:"作品库",icon:Clapperboard},{href:"/admin/comments",label:"评论库",icon:MessageSquareText}]},
  {title:"系统管理",items:[{href:"/admin/audit",label:"审计日志",icon:Shield},{href:"/admin/settings",label:"全局设置",icon:Settings}]}
];
export function AdminShell({children}:{children:ReactNode}){
  const path=usePathname(),router=useRouter();
  const [menuOpen,setMenuOpen]=useState(false),[collapsed,setCollapsed]=useState(false);
  const title=groups.flatMap(group=>group.items).filter(item=>path===item.href||path.startsWith(item.href+"/")).sort((a,b)=>b.href.length-a.href.length)[0]?.label||"工作台";
  useEffect(()=>{setMenuOpen(false)},[path]);
  useEffect(()=>{if(!menuOpen)return;const close=(e:KeyboardEvent)=>{if(e.key==="Escape")setMenuOpen(false)};window.addEventListener("keydown",close);return()=>window.removeEventListener("keydown",close)},[menuOpen]);
  async function logout(){await fetch("/api/auth/logout",{method:"POST"});router.replace("/login");}
  return <AuthGate adminOnly><div className={`app-shell ${collapsed?"sidebar-collapsed":""}`}>
    <a href="#main-content" className="skip-link">跳转到工作区</a>
    {menuOpen&&<button type="button" className="nav-overlay" aria-label="关闭导航" onClick={()=>setMenuOpen(false)}/>}
    <aside id="socialtask-navigation" className={`sidebar ${menuOpen?"open":""}`}>
      <Link href="/admin" className="brand" title="3COOL · SocialTask SCRM"><BrandMark/><div className="brand-copy"><b>SocialTask <span>SCRM</span></b><small>3COOL · 企业私域协同</small></div></Link>
      <button type="button" className="icon-btn nav-close" onClick={()=>setMenuOpen(false)} aria-label="关闭导航"><X size={18}/></button>
      <nav className="side-nav" aria-label="后台模块">{groups.map(group=><div className="nav-group" key={group.title}><div className="side-label">{group.title}</div>{group.items.map(item=><Link key={item.href} href={item.href} onClick={()=>setMenuOpen(false)} title={item.label} aria-current={path===item.href?"page":undefined} className={`nav-link ${path===item.href?"active":""}`}><item.icon size={18} aria-hidden="true"/><span>{item.label}</span></Link>)}</div>)}</nav>
      <div className="side-bottom"><div className="side-user"><div className="user-avatar">ST</div><div className="side-user-copy"><b>管理工作台</b><small>角色权限保护</small></div><button type="button" className="icon-btn" onClick={logout} aria-label="退出登录" title="退出登录"><LogOut size={17}/></button></div></div>
    </aside>
    <div className="shell-main"><header className="topbar"><div className="breadcrumb">
      <button type="button" className="icon-btn menu-toggle" aria-controls="socialtask-navigation" aria-expanded={menuOpen} onClick={()=>setMenuOpen(v=>!v)} aria-label="打开导航"><Menu size={21}/></button>
      <button type="button" className="icon-btn desktop-collapse" aria-controls="socialtask-navigation" aria-expanded={!collapsed} onClick={()=>setCollapsed(v=>!v)} aria-label={collapsed?"展开导航":"收起导航"}>{collapsed?<PanelLeftOpen size={19}/>:<PanelLeftClose size={19}/>}</button>
      <span className="crumb-root">工作台</span><ChevronRight size={14} className="crumb-root"/><span className="active">{title}</span></div>
      <div className="top-actions"><span className="workspace-label"><Shield size={15}/> 企业内部工作区</span><div className="topbar-divider"/><button type="button" className="icon-btn" onClick={logout} aria-label="退出登录" title="退出登录"><LogOut size={18}/></button></div>
    </header><main id="main-content" className="content" tabIndex={-1}>{children}</main></div>
  </div></AuthGate>;
}
