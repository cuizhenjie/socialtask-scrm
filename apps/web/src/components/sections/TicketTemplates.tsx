"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, Plus } from "lucide-react";
import { PageFrame } from "@/components/DesignSystem";
import { TicketFormDesigner } from "@/components/TicketFormDesigner";
import { TicketFields, TicketResultNotes, fieldLabelWarnings, resultNotesLabel, type TicketTemplate } from "@/components/TicketFields";
import { Feedback, Field, Modal, PageHeading, SubmitButton } from "@/components/Ui";
import { api, ApiError, jsonPost } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { MAX_TEMPLATE_FIELDS, newTemplateKey } from "@/lib/ticket-template-editor";

const endpoint = "ticket-templates";
type DraftIssue = { message: string; invalidTitle?: boolean; fieldKey?: string };
const emptyDraft = (): TicketTemplate => ({ key: "", title: "", version: 0, fields: [] });

function TemplatePreview({ template, onClose }: { template: TicketTemplate; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string | number | boolean>>({});
  const [notes, setNotes] = useState("");

  return (
    <Modal title="表单预览" onClose={onClose}>
      <h3 className="mb-1 break-words font-semibold">{template.title.trim() || "未命名模板"}</h3>
      <p className="muted mb-4 text-xs">可在这里试填字段。文件上传在实际工单中开放。</p>
      {(["DISPATCH", "RESPONSE"] as const).map((phase) => {
        const fields = template.fields.filter((field) => field.phase === phase);
        return (
          <fieldset key={phase}>
            <legend>{phase === "DISPATCH" ? "下发字段" : "回传字段"}</legend>
            {phase === "RESPONSE" && <TicketResultNotes value={notes} onChange={setNotes} label={resultNotesLabel(fields)} />}
            {fields.length ? (
              <TicketFields fields={fields} values={values} onChange={setValues}
                packages={[{ id: 1, title: "示例素材包" }]} preview />
            ) : phase === "DISPATCH" && <p className="muted text-xs">此阶段尚未添加字段</p>}
          </fieldset>
        );
      })}
    </Modal>
  );
}

export default function TicketTemplates() {
  const [templates, setTemplates] = useState<TicketTemplate[]>([]);
  const [draft, setDraft] = useState<TicketTemplate>(emptyDraft);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [issue, setIssue] = useState<DraftIssue | null>(null);
  const [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const fieldNameRef = useRef<HTMLInputElement>(null);
  const action = useAction();

  useEffect(() => {
    let active = true;
    api<TicketTemplate[]>(endpoint)
      .then((items) => { if (active) setTemplates(items); })
      .catch((error: Error) => { if (active) setLoadError(error.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  function openDraft(template: TicketTemplate = { ...emptyDraft(), key: newTemplateKey("tpl") }) {
    setDraft(template);
    setSelectedKey(template.fields[0]?.key ?? null);
    setIssue(null);
    setConflict(false);
    action.reset();
  }

  function editDraft(next: TicketTemplate) {
    setIssue(null);
    action.reset();
    // A first visit starts with an empty server-renderable form. Give it an identity
    // on the first edit, then keep that identity across edits and publish retries.
    setDraft(next.key ? next : { ...next, key: newTemplateKey("tpl") });
  }

  async function loadPublishedVersion() {
    const current = await action.run(() => api<TicketTemplate[]>(endpoint));
    if (!current) return;
    setLoadError("");
    setTemplates(current);
    const published = current.find((item) => item.key === draft.key);
    if (published) openDraft(published);
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action.busy || loading) return;
    action.reset();
    const title = draft.title.trim();
    if (!title || title.length > 100) {
      setIssue({ message: "请填写 1–100 字的模板名称。", invalidTitle: true });
      titleRef.current?.focus();
      return;
    }
    if (!draft.fields.length || draft.fields.length > MAX_TEMPLATE_FIELDS) {
      setIssue({ message: `请从组件库添加 1–${MAX_TEMPLATE_FIELDS} 个字段。` });
      return;
    }
    const fields = draft.fields.map((field) => ({ ...field, label: field.label.trim() }));
    const invalid = fields.findIndex((field) => !field.label || field.label.length > 100);
    if (invalid !== -1) {
      const fieldKey = fields[invalid].key;
      setIssue({ message: `请为第 ${invalid + 1} 个字段填写 1–100 字的名称。`, fieldKey });
      setSelectedKey(fieldKey);
      requestAnimationFrame(() => fieldNameRef.current?.focus());
      return;
    }
    setIssue(null);
    setConflict(false);
    const saved = await action.run(async () => {
      try {
        return await jsonPost<TicketTemplate>(endpoint, { key: draft.key, expectedVersion: draft.version, title, fields });
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) setConflict(true);
        throw error;
      }
    }, "模板版本已发布");
    if (saved) {
      setDraft(saved);
      setTemplates((items) => [...items.filter((item) => item.key !== saved.key), saved]);
    }
  }

  const labelWarnings = fieldLabelWarnings(draft.fields);

  return (
    <PageFrame kind="settings" label="工单模板">
      <PageHeading eyebrow="TICKETS / TEMPLATES" title="工单模板"
        description="设计派单和回传时填写的表单。每张工单保留创建时使用的模板版本。"
        actions={<button type="button" className="btn" disabled={action.busy}
          onClick={() => { openDraft(); titleRef.current?.focus(); }}>
          <Plus size={16} aria-hidden="true" /> 新建模板
        </button>} />
      <Feedback error={loadError} />
      <form onSubmit={publish} noValidate aria-labelledby="template-editor-title">
        <section className="panel mb-4 p-4 md:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 id="template-editor-title" className="panel-title">
              {draft.version ? `修订模板 · v${draft.version}` : "新建模板草稿"}
            </h2>
            {draft.version > 0 && (
              <details className="muted min-w-0 max-w-full text-xs">
                <summary className="cursor-pointer">机器人建单引用</summary>
                <code className="mt-1 block select-all break-all">{draft.key}@{draft.version}</code>
              </details>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-2 md:gap-5 [&_.form-group]:mb-0 [&_.form-group]:min-w-0">
            <Field label="模板名称" tip={issue?.invalidTitle ? issue.message : undefined}>
              <input ref={titleRef} value={draft.title} required maxLength={100} disabled={action.busy}
                aria-invalid={issue?.invalidTitle || undefined} placeholder="例如：门店设备巡检"
                onChange={(event) => editDraft({ ...draft, title: event.target.value })} />
            </Field>
            <Field label="已发布模板">
              <select value={draft.version ? draft.key : ""} disabled={loading || action.busy || !templates.length}
                onChange={(event) => openDraft(templates.find((item) => item.key === event.target.value))}>
                <option value="">{loading ? "正在读取模板…" : templates.length ? "选择模板继续编辑" : "还没有已发布模板"}</option>
                {[...templates].sort((a, b) => a.title.localeCompare(b.title, "zh-CN")).map((item) =>
                  <option key={item.key} value={item.key}>{item.title} · v{item.version}</option>)}
              </select>
            </Field>
          </div>
        </section>
        <TicketFormDesigner fields={draft.fields} selectedKey={selectedKey} onSelect={setSelectedKey}
          onChange={(fields) => editDraft({ ...draft, fields })} fieldNameRef={fieldNameRef}
          invalidKey={issue?.fieldKey ?? null} disabled={action.busy} />
        {labelWarnings.length > 0 && (
          <div className="mb-4 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            <b>字段命名提醒（不影响发布）</b>
            <ul className="mt-1 list-disc pl-5">
              {labelWarnings.map((message, index) => <li key={index}>{message}</li>)}
            </ul>
          </div>
        )}
        <Feedback error={issue?.message || action.error} message={action.message} />
        <div className="form-actions flex-wrap">
          {conflict && <button type="button" className="btn" disabled={action.busy}
            onClick={loadPublishedVersion}>载入已发布版本</button>}
          <button type="button" className="btn" disabled={action.busy || !draft.fields.length} onClick={() => setPreview(true)}>
            <Eye size={16} aria-hidden="true" /> 预览表单
          </button>
          <SubmitButton busy={action.busy} disabled={loading}>发布 v{draft.version + 1}</SubmitButton>
        </div>
      </form>
      {preview && <TemplatePreview template={draft} onClose={() => setPreview(false)} />}
    </PageFrame>
  );
}
