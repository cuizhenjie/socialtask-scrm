"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Search, type LucideIcon } from "lucide-react";
import Input from "@douyinfe/semi-ui/lib/es/input";
import "@douyinfe/semi-ui/lib/es/_base/base.css";

type Entry = { label:string; group:string; href:string; icon:LucideIcon };

export default function ModuleFinder({items,onSelect}:{items:Entry[];onSelect:(href:string)=>void}) {
  const [query,setQuery] = useState("");
  const [index,setIndex] = useState(0);
  const listId = useId();
  const active = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = items.filter(({label,group,href}) => {
    const target = [label,group,href.split("/").pop()].join(" ").toLowerCase();
    return terms.every(word => target.includes(word));
  });
  useEffect(() => {
    // Wait for the dialog to capture its return focus, even with a cached client chunk.
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  },[]);
  useEffect(() => { active.current?.scrollIntoView({block:"nearest"}); },[query,index]);

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (!matches.length || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onSelect(matches[index].href);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setIndex(i => (i + step + matches.length) % matches.length);
    }
  }
  return <div className="module-finder">
    <Input ref={input} autoComplete="off" aria-label="搜索功能" placeholder="输入功能名称，如客户、工单、回访"
      role="combobox" aria-autocomplete="list" aria-expanded aria-controls={listId}
      aria-activedescendant={matches.length ? listId+"-"+index : undefined}
      size="large" prefix={<Search size={18}/>} composition showClear value={query}
      onChange={value=>{setQuery(value); setIndex(0);}} onKeyDown={navigate}/>
    <div className="find-results" id={listId} role="listbox" aria-label="后台功能">
      {matches.map((item,i)=><div key={item.href} role="option" ref={index===i ? active : null}
        id={listId+"-"+i} aria-selected={index===i} onMouseDown={e=>e.preventDefault()} onClick={()=>onSelect(item.href)}>
        <item.icon size={18} aria-hidden="true"/><strong>{item.label}</strong><small>{item.group}</small><ChevronRight size={15}/>
      </div>)}
    </div>
    {matches.length ? <p className="find-help">↑ ↓ 选择　回车打开　Esc 关闭</p> : <p role="status">未找到匹配的功能</p>}
  </div>;
}
