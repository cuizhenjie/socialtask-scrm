"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import SemiTable from "@douyinfe/semi-ui/lib/es/table";
import "@douyinfe/semi-ui/lib/es/_base/base.css";
import { Empty } from "./Ui";
import "./records.css";

type Row = { key:number; cells:ReactNode[] };

export default function RecordTable({head,rows}:{head:string[];rows:ReactNode[][]}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [overflow,setOverflow] = useState(false);
  useEffect(() => {
    const region = wrap.current;
    if (!region) return;
    const check = () => setOverflow(region.scrollWidth > region.clientWidth + 1);
    const observer = new ResizeObserver(check);
    const table = region.querySelector("table");
    observer.observe(region);
    if (table) observer.observe(table);
    check();
    return () => observer.disconnect();
  },[head.length,rows.length]);
  if (!rows.length) return <div className="table-panel"><Empty/></div>;
  const columns = head.map((title,i)=>({
    title,
    key:String(i),
    className:title==="操作" && i===head.length-1 ? "record-actions" : undefined,
    render:(_:unknown,row:Row)=><div className="record-value">
      <span aria-hidden="true" className="record-label">{title}</span>
      <div className="record-cell">{row.cells[i]}</div>
    </div>
  }));
  return <div className="table-panel record-panel">
    <div ref={wrap} className="table-wrap" tabIndex={overflow ? 0 : undefined} role="region" aria-label={overflow ? "数据列表，可横向滚动" : "数据列表"}>
      <SemiTable<Row> columns={columns} dataSource={rows.map((cells,key)=>({key,cells}))}
        pagination={false} size="middle" tableLayout="auto"/>
    </div>
    <div className="table-foot"><span>当前 <strong>{rows.length}</strong> 条</span>{overflow && <span className="muted">横向滚动查看更多列</span>}</div>
  </div>;
}
