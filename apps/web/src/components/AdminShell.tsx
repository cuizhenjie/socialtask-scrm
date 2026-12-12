"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
  LayoutDashboard, UsersRound, ClipboardList, Clapperboard, MessageSquareText, ContactRound,
  Mail, Shield, Timer, BarChart3, PanelLeftClose, PanelLeftOpen, LogOut, Menu, ChevronRight,
  X, Settings, Search, CalendarClock, Library, Layers, FileSliders, MessagesSquare
} from "lucide-react";
import { BrandMark } from "./DesignSystem";
import { AuthGate } from "./AuthGate";
import { Modal, useDialogFocus } from "./Ui";
import "./navigation.css";

const Finder = dynamic(() => import("./ModuleFinder"), {ssr:false});
const preference = "socialtask.admin.navCollapsed";
const groups = [
  {title:"客户运营",items:[
    {href:"/admin",label:"客户与工单看板",icon:LayoutDashboard},
    {href:"/admin/customers",label:"客户档案",icon:ContactRound},
    {href:"/admin/kf",label:"微信客服会话",icon:MessageSquareText},
    {href:"/admin/messages",label:"企微内部消息",icon:Mail},
    {href:"/admin/people",label:"企微组织架构",icon:UsersRound}
  ]},
  {title:"工单管理",items:[
    {href:"/admin/tasks",label:"工单中心",icon:ClipboardList},
    {href:"/admin/followups",label:"次日回访",icon:CalendarClock},
    {href:"/admin/reports",label:"工单统计",icon:BarChart3},
    {href:"/admin/ticket-templates",label:"工单模板",icon:FileSliders},
    {href:"/admin/sla",label:"SLA 提醒策略",icon:Timer}
  ]},
  {title:"内容与数据治理",items:[
    {href:"/admin/content",label:"内容素材",icon:Library},
    {href:"/admin/batches",label:"发布批次",icon:Layers},
    {href:"/admin/works",label:"作品库",icon:Clapperboard},
    {href:"/admin/comments",label:"评论库",icon:MessagesSquare}
  ]},
  {title:"系统管理",items:[
    {href:"/admin/audit",label:"审计日志",icon:Shield},
    {href:"/admin/settings",label:"全局设置",icon:Settings}
  ]}
];
const modules = groups.flatMap(group => group.items.map(item => ({...item, group:group.title})));

export function AdminShell({children}:{children:ReactNode}) {
  return <AuthGate adminOnly>{user => <Workspace username={String(user.username)} role={user.role === "admin" ? "管理员" : "业务主管"}>{children}</Workspace>}</AuthGate>;
}

function Workspace({children,username,role}:{children:ReactNode;username:string;role:string}) {
  const path = usePathname(), router = useRouter();
  const [menuOpen,setMenuOpen] = useState(false);
  const [collapsed,setCollapsed] = useState(false);
  const [searchOpen,setSearchOpen] = useState(false);
  const [logoutState,setLogoutState] = useState<"idle"|"pending"|"failed">("idle");
  const [shortcut,setShortcut] = useState("Ctrl K");
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const current = modules.find(item => path === item.href || (item.href !== "/admin" && path.startsWith(item.href+"/")));
  useDialogFocus(sidebar, () => setMenuOpen(false), menuOpen, menuTrigger);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem(preference) === "1"); } catch { /* 仍可在当前会话切换 */ }
    if (navigator.platform.startsWith("Mac")) setShortcut("⌘ K");
    const mobile = window.matchMedia("(max-width: 850px)");
    function resize() { if (!mobile.matches) setMenuOpen(false); }
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (document.querySelector('[aria-modal="true"],dialog[open]') ||
          (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input,textarea,select")))) return;
      event.preventDefault();
      setSearchOpen(true);
    }
    mobile.addEventListener("change", resize);
    window.addEventListener("keydown", handleKey);
    return () => {
      mobile.removeEventListener("change", resize);
      window.removeEventListener("keydown", handleKey);
    };
  },[]);
  useEffect(() => { setMenuOpen(false); setSearchOpen(false); },[path]);
  useEffect(() => {
    const active = sidebar.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (active?.getClientRects().length) active.scrollIntoView({block:"nearest"});
  }, [path,menuOpen,collapsed]);

  function toggle() {
    setCollapsed(!collapsed);
    try { localStorage.setItem(preference,collapsed ? "0" : "1"); } catch { /* 浏览器可能禁用了存储 */ }
  }
  async function logout() {
    setLogoutState("pending");
    try {
      const response = await fetch("/api/auth/logout",{method:"POST"});
      if (!response.ok) throw new Error();
      router.replace("/login");
    } catch { setLogoutState("failed"); }
  }
  const toggleLabel = collapsed ? "展开导航" : "收起导航";
  return <div className={`app-shell ${collapsed ? "sidebar-collapsed" : ""}`}>
    <a href="#main-content" className="skip-link">跳转到工作区</a>
    {menuOpen && <div className="nav-overlay" aria-hidden="true" onClick={()=>setMenuOpen(false)}/>}
    <aside ref={sidebar} id="socialtask-navigation" className={`sidebar ${menuOpen ? "open" : ""}`}
      role={menuOpen ? "dialog" : undefined} aria-label={menuOpen ? "移动导航" : undefined}
      aria-modal={menuOpen || undefined} tabIndex={-1}>
      <Link href="/admin" className="brand" aria-label="SocialTask SCRM 首页" onClick={()=>setMenuOpen(false)}>
        <BrandMark/><div className="brand-copy"><b>SocialTask <span>SCRM</span></b><small>3COOL · 企业私域协同</small></div>
      </Link>
      <button type="button" className="icon-btn nav-close" data-initial-focus onClick={()=>setMenuOpen(false)} aria-label="关闭导航"><X size={18}/></button>
      <nav className="side-nav" aria-label="后台模块">{groups.map(group=><div className="nav-group" key={group.title}>
        <div className="side-label">{group.title}</div>
        {group.items.map(item=><Link key={item.href} href={item.href} onClick={()=>setMenuOpen(false)}
          title={item.label} aria-current={current?.href===item.href ? "page" : undefined}
          className={`nav-link ${current?.href===item.href ? "active" : ""}`}>
          <item.icon size={17} aria-hidden="true"/><span>{item.label}</span>
        </Link>)}
      </div>)}</nav>
      <div className="side-bottom">
        <div className="side-user">
          <div className="user-avatar" aria-hidden="true">{Array.from(username)[0]?.toUpperCase()}</div>
          <div className="side-user-copy"><b title={username}>{username}</b><small>{role}</small></div>
          <button type="button" className="icon-btn" disabled={logoutState==="pending"} onClick={logout} aria-label="退出登录" title="退出登录"><LogOut size={17}/></button>
        </div>
        {logoutState==="failed" && <div role="alert">退出失败，请重试</div>}
      </div>
    </aside>
    <div className="shell-main" inert={menuOpen}>
      <header className="topbar"><div className="breadcrumb">
        <button ref={menuTrigger} type="button" className="icon-btn menu-toggle" aria-controls="socialtask-navigation" aria-expanded={menuOpen} onClick={()=>setMenuOpen(true)} aria-label="打开导航"><Menu size={21}/></button>
        <button type="button" className="icon-btn desktop-collapse" aria-controls="socialtask-navigation" aria-expanded={!collapsed} onClick={toggle} aria-label={toggleLabel} title={toggleLabel}>{collapsed ? <PanelLeftOpen size={19}/> : <PanelLeftClose size={19}/>}</button>
        <span className="crumb-root">{current?.group ?? "工作台"}</span><ChevronRight size={14} className="crumb-root"/><span className="active">{current?.label ?? "工作台"}</span>
      </div>
      <div className="top-actions">
        <button type="button" className="find-trigger" onClick={()=>setSearchOpen(true)} aria-label="快速查找" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k"><Search size={16}/><span>快速查找</span><kbd>{shortcut}</kbd></button>
      </div></header>
      <main id="main-content" className="content" tabIndex={-1}>{children}</main>
    </div>
    {searchOpen && <Modal title="快速查找" onClose={()=>setSearchOpen(false)}>
      <Finder items={modules} onSelect={href=>{setSearchOpen(false); router.push(href);}}/>
    </Modal>}
  </div>;
}
