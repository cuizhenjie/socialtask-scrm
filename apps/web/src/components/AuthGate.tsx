"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { loginUrl } from "@/lib/login-return";
import type { RecordRow } from "@/lib/api";

export function AuthGate({children, adminOnly=false}:{
  children: ReactNode | ((user:RecordRow) => ReactNode);
  adminOnly?: boolean;
}) {
  const [user,setUser] = useState<RecordRow|null>(null);
  const [failed,setFailed] = useState(false);
  const [attempt,setAttempt] = useState(0);
  const router = useRouter();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/auth/session",{ cache:"no-store",signal:controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          router.replace(loginUrl(window.location.pathname));
          return;
        }
        if (!response.ok) throw new Error("Session unavailable");
        const value = await response.json();
        if (controller.signal.aborted) return;
        if (adminOnly && !["admin","manager"].includes(value.role)) router.replace("/m");
        else setUser(value);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  },[router,adminOnly,attempt]);
  if (failed) return <div className="boot" role="alert">暂时无法验证登录状态
    <button className="btn" type="button" onClick={()=>{setFailed(false); setAttempt(v=>v+1);}}><RefreshCw size={15}/>重新连接</button>
  </div>;
  if (!user) return <div className="boot" role="status"><LoaderCircle size={25} className="spin"/>正在验证登录身份…</div>;
  return <>{typeof children === "function" ? children(user) : children}</>;
}
