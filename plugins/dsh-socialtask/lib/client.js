// DSH web/desktop client half. The CRM runs as a top-level browser page.
window.__ModuleLoader__.load({
  id: "dsh-socialtask",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const PANEL = "socialtask-workbench";
    const english = /^en\b/i.test(navigator.language);
    const t = (zh, en) => english ? en : zh;
    const title = t("SocialTask 工作台", "SocialTask Workbench");

    function safeLink(raw) {
      if (typeof raw !== "string") return null;
      try {
        const u = new URL(raw);
        const local = ["localhost","127.0.0.1","[::1]"].includes(u.hostname);
        return !u.username&&!u.password&&!u.search&&!u.hash&&
          (u.protocol==="https:"||u.protocol==="http:"&&local)?u.href:null;
      } catch { return null; }
    }

    function Panel() {
      const [entry, setEntry] = React.useState({status:"loading"});
      React.useEffect(() => {
        const stop = new AbortController();
        const timeout = setTimeout(() => stop.abort(), 8000);
        let mounted = true;
        fetch("/socialtask-workbench/entry", {signal:stop.signal,cache:"no-store",redirect:"error",credentials:"same-origin"})
          .then(response => { if (!response.ok) throw Error("entry unavailable"); return response.json(); })
          .then(data => { if (mounted) setEntry(data); })
          .catch(() => { if (mounted) setEntry({status:"unavailable"}); })
          .finally(() => clearTimeout(timeout));
        return () => { mounted=false; clearTimeout(timeout); stop.abort(); };
      }, []);
      const url = entry.status==="ready"?safeLink(entry.workbenchUrl):null;
      const status = entry.status==="loading"?t("正在读取工作台地址…","Loading the workbench address…"):
        entry.status==="not-configured"?t("请由管理员配置 SOCIALTASK_APP_URL 后重启宿主。","Set SOCIALTASK_APP_URL and restart the host."):
        entry.status==="invalid-address"?t("工作台地址无效，请联系管理员。","The workbench address is invalid. Contact your administrator."):
        t("工作台入口暂不可用，重新打开面板可重试。","Entry is unavailable. Reopen this panel to retry.");
      return h("main",{style:{margin:"min(8vh,64px) auto",maxWidth:"680px",padding:"24px"}},
        h("p",{style:{fontWeight:700,letterSpacing:"0.12em"}},"3COOL · SOCIALTASK SCRM"),
        h("h1",null,title),
        h("p",null,t("在 SocialTask 页面登录。管理人员进入运营工作台，执行人员进入我的任务。","Sign in on SocialTask. Managers open the operations workbench; members open My Tasks.")),
        url?h("a",{href:url,target:"_blank",rel:"noopener noreferrer",style:{display:"inline-block",padding:"10px 16px",borderRadius:"8px",background:"#2055d6",color:"white",fontWeight:700}},t("打开 SocialTask 工作台","Open SocialTask Workbench")):
          h("p",{role:"status"},status),
        h("p",{style:{marginTop:"24px"}},t("插件不会接收账号密码，也不会自动发送消息或创建工单。","The plugin does not receive credentials, send messages, or create tickets automatically.")));
    }
    function Icon({size=18}) {
      return h("svg",{width:size,height:size,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.6,"aria-hidden":true},
        h("path",{d:"M3 4h18v16H3zM3 9h18M9 9v11m3-7h6m-6 3h4"}));
    }
    function apply(ctx) {
      ctx.slots.inject("sidebar.panellist",()=>ctx.slots.register({name:"sidebar.panellist",id:PANEL,order:6,label:()=>title},Icon));
      ctx.slots.inject("main",()=>ctx.slots.register({name:"main",key:PANEL},Panel));
    }
    return {[Symbol.toStringTag]:"Module",isPlugin:true,inject:["slots"],apply};
  },
});
