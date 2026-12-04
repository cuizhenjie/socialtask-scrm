"use client";
import { useState, type FormEvent } from "react";
import { Download, Upload } from "lucide-react";
import { archiveBatches } from "@/lib/archive-batches.mjs";
import { jsonPost, type RecordRow } from "@/lib/api";
import { useRows } from "@/lib/hooks";
import { Feedback, Field, Modal, SubmitButton } from "@/components/Ui";

const PAGE_SIZE = 25;

export function useArchiveRows(path: string, filters: Record<string, string>) {
  const params = new URLSearchParams(Object.entries(filters).filter(([,value]) => value !== ""));
  const filterKey = params.toString();
  const [paging, setPaging] = useState<{ filters: string; cursors: string[] }>({ filters: "", cursors: [] });
  const cursors = paging.filters === filterKey ? paging.cursors : [];
  const cursor = cursors.at(-1);
  if (cursor) params.set("beforeId", cursor);
  params.set("limit", String(PAGE_SIZE + 1));
  const data = useRows(path + "?" + params.toString());
  const rows = data.rows.slice(0, PAGE_SIZE);
  const hasNext = data.rows.length > PAGE_SIZE;
  return { ...data, rows, page: cursors.length + 1, hasNext,
    next: () => { if (hasNext) setPaging({ filters: filterKey, cursors: [...cursors, String(rows[rows.length-1].id)] }); },
    previous: () => setPaging({ filters: filterKey, cursors: cursors.slice(0, -1) }) };
}

export function ArchivePager({ page, hasNext, next, previous }: Pick<ReturnType<typeof useArchiveRows>, "page"|"hasNext"|"next"|"previous">) {
  if (page === 1 && !hasNext) return null;
  return <div className="row-actions"><button type="button" className="btn btn-sm" disabled={page === 1} onClick={previous}>上一页</button>
    <span className="small muted">第 {page} 页</span><button type="button" className="btn btn-sm" disabled={!hasNext} onClick={next}>下一页</button></div>;
}

const example = { platform: "douyin", works: [{ externalWorkId: "work-1", title: "示例作品", url: "https://example.org/works/1" }],
  comments: [{ externalWorkId: "work-1", externalCommentId: "comment-1", nickname: "示例用户", authorUid: "uid-1", content: "示例评论" }] };

export function ArchiveImport({ reload }: { reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || busy) return;
    let workCount = 0, commentCount = 0;
    setError(""); setBusy(true);
    try {
      const page = JSON.parse(await file.text());
      for (const batch of archiveBatches(page)) {
        await jsonPost("governance/import", batch);
        workCount += batch.works.length;
        commentCount += batch.comments.length;
      }
      if (!workCount && !commentCount) throw new Error("文件中没有作品或评论");
      setReceipt("已处理 " + workCount + " 条作品、" + commentCount + " 条评论。");
      setOpen(false); reload();
    } catch (error) {
      const progress = workCount || commentCount ? "已处理 " + workCount + " 条作品、" + commentCount + " 条评论，可修正后重试。" : "";
      setError(progress + (error instanceof SyntaxError ? "文件不是有效的 JSON" : (error as Error).message));
      if (workCount || commentCount) reload();
    } finally { setBusy(false); }
  }
  return <><button type="button" className="btn" onClick={() => { setOpen(true); setFile(null); setError(""); setReceipt(""); }}><Upload size={15}/>导入采集文件</button>
    {receipt && <span className="small" role="status">{receipt}</span>}
    {open && <Modal title="导入作品和评论" onClose={() => { if (!busy) setOpen(false); }}>
      <form onSubmit={submit}>
        <Field label="采集文件（JSON）" tip="作品与评论使用渠道提供的稳定编号。重新导入同一记录会更新内容。">
          <input type="file" required disabled={busy} accept=".json,application/json" onChange={e => setFile(e.target.files?.[0] ?? null)}/>
        </Field>
        <a className="link-blue" download="作品评论导入示例.json" href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(example, null, 2))}>
          <Download size={14}/> 下载格式示例
        </a>
        <Feedback error={error}/>
        <div className="form-actions"><button className="btn" type="button" disabled={busy} onClick={() => setOpen(false)}>取消</button>
          <SubmitButton busy={busy} disabled={!file}>导入</SubmitButton></div>
      </form>
    </Modal>}
  </>;
}

export function ArchiveLink({ row }: { row: RecordRow }) {
  const url = row.comment_url || row.work_url;
  return url ? <a className="link-blue" href={String(url)} target="_blank" rel="noreferrer">
    {row.comment_url ? "打开原评论" : "打开作品"}</a> : <>—</>;
}
