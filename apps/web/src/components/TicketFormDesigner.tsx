"use client";

import { useId, useRef, useState, type DragEvent, type Ref } from "react";
import {
  ArrowDown, ArrowUp, ChevronDown, FileAudio, GripVertical, ImageIcon,
  Link2, ListChecks, ListPlus, PackageCheck, Trash2, Type, Video,
} from "lucide-react";
import { Field } from "@/components/Ui";
import type { TicketField } from "@/components/TicketFields";
import { Switch } from "@/components/ui/switch";
import { MAX_TEMPLATE_FIELDS, newTemplateKey } from "@/lib/ticket-template-editor";
import styles from "./TicketFormDesigner.module.css";

type Kind = TicketField["kind"];
const components = {
  TEXT: { label: "文字", icon: Type, hint: "填写文字" },
  HTTPS_URL: { label: "外部文章链接", icon: Link2, hint: "https://" },
  CHECKBOX: { label: "是/否", icon: ListChecks, hint: "请选择" },
  IMAGE: { label: "图片", icon: ImageIcon, hint: "选择图片文件" },
  VIDEO: { label: "视频", icon: Video, hint: "选择视频文件" },
  AUDIO: { label: "音频", icon: FileAudio, hint: "选择音频文件" },
  MATERIAL_PACKAGE: { label: "已审核素材包", icon: PackageCheck, hint: "选择已审核素材包" },
} satisfies Record<Kind, { label: string; icon: typeof Type; hint: string }>;
const kinds = Object.keys(components) as Kind[];

type DragSource = { kind: Kind } | { key: string };
type DesignerProps = {
  fields: TicketField[];
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onChange: (fields: TicketField[]) => void;
  fieldNameRef: Ref<HTMLInputElement>;
  invalidKey: string | null;
  disabled: boolean;
};

export function TicketFormDesigner({
  fields, selectedKey, onSelect, onChange, fieldNameRef, invalidKey, disabled,
}: DesignerProps) {
  const selectedIndex = fields.findIndex(field => field.key === selectedKey);
  const selected = fields[selectedIndex];
  const canAdd = !disabled && fields.length < MAX_TEMPLATE_FIELDS;
  const propertiesId = useId();
  const requiredId = useId();
  const canvas = useRef<HTMLElement>(null);
  const properties = useRef<HTMLElement>(null);
  const dragSource = useRef<DragSource | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  function add(kind: Kind, at = fields.length) {
    if (!canAdd) return;
    const field: TicketField = {
      key: newTemplateKey("field"), label: components[kind].label, kind, phase: "DISPATCH", required: true,
    };
    const next = fields.slice();
    next.splice(at, 0, field);
    onChange(next);
    selectForEditing(field.key);
  }

  function move(from: number, to: number) {
    if (disabled || !fields[from] || !fields[to] || from === to) return;
    const next = fields.slice();
    const [field] = next.splice(from, 1);
    next.splice(to, 0, field);
    onChange(next);
    onSelect(field.key);
  }

  function removeSelected() {
    if (disabled || !selected) return;
    const next = fields.filter(field => field.key !== selected.key);
    onChange(next);
    onSelect((next[selectedIndex] ?? next[selectedIndex - 1])?.key ?? null);
  }

  function edit(patch: Partial<Omit<TicketField, "key">>) {
    if (!disabled && selected) {
      onChange(fields.map(field => field.key === selected.key ? { ...field, ...patch } : field));
    }
  }

  function selectForEditing(key: string) {
    onSelect(key);
    requestAnimationFrame(() => {
      const panel = properties.current;
      if (panel && canvas.current && panel.getBoundingClientRect().top >= canvas.current.getBoundingClientRect().bottom) {
        panel.focus({ preventScroll: true });
        panel.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
  }

  function startDrag(event: DragEvent, source: DragSource) {
    event.dataTransfer.effectAllowed = "kind" in source ? "copy" : "move";
    event.dataTransfer.setData("application/x-socialtask-ticket-field", "1");
    dragSource.current = source;
  }

  function finishDrag() {
    dragSource.current = null;
    setDropIndex(null);
  }

  function acceptDrag(event: DragEvent<HTMLElement>, drop = false) {
    const source = dragSource.current;
    if (!source || disabled) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "kind" in source ? "copy" : "move";
    const rows = Array.from(event.currentTarget.querySelectorAll("ol > li"));
    const nextRow = rows.findIndex(row => {
      const { top, height } = row.getBoundingClientRect();
      return event.clientY < top + height / 2;
    });
    const at = nextRow < 0 ? rows.length : nextRow;
    if (!drop) {
      setDropIndex(at);
      return;
    }
    finishDrag();
    if ("kind" in source) {
      add(source.kind, at);
    } else {
      const from = fields.findIndex(field => field.key === source.key);
      move(from, from < at ? at - 1 : at);
    }
  }

  return <div className={styles.container}><div className={styles.designer}>
    <section className={styles.panel} aria-label="组件库">
      <header className={styles.panelHeading}><h2>组件库</h2></header>
      <div className={styles.palette}>
        {kinds.map(kind => {
          const { label, icon: Icon } = components[kind];
          return <button type="button" className={styles.tool} key={kind} aria-label={`添加${label}`}
            draggable={canAdd} disabled={!canAdd} onClick={() => add(kind)}
            onDragStart={event => startDrag(event, { kind })} onDragEnd={finishDrag}>
            <Icon size={16} aria-hidden="true" />{label}
          </button>;
        })}
      </div>
    </section>

    <section ref={canvas} className={`${styles.panel} ${styles.canvas}`} aria-label="表单画布"
      onDragOver={event => acceptDrag(event)} onDrop={event => acceptDrag(event, true)}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropIndex(null);
      }}>
      <header className={styles.panelHeading}>
        <h2>表单画布</h2>
        <span className={styles.count}>{fields.length} / {MAX_TEMPLATE_FIELDS} 个字段</span>
      </header>
      {fields.length === 0
        ? <div className={styles.emptyCanvas} data-active={dropIndex === 0}>
            <ListPlus size={26} aria-hidden="true" /><p>点击组件或将其拖入画布</p>
          </div>
        : <ol className={styles.fieldList}>
            {fields.map((field, index) => {
              const { label: typeLabel, hint, icon: Icon } = components[field.kind];
              const label = field.label.trim() || "未命名字段";
              const phaseLabel = field.phase === "DISPATCH" ? "下发" : "回传";
              const menu = field.kind === "CHECKBOX" || field.kind === "MATERIAL_PACKAGE";
              return <li key={field.key} data-before={dropIndex === index} data-after={dropIndex === fields.length && index === fields.length - 1}>
                <button type="button" className={styles.fieldCard} aria-label={label} aria-pressed={field.key === selectedKey}
                  aria-description={`${typeLabel}，${phaseLabel}，${field.required ? "必填" : "选填"}`}
                  aria-controls={propertiesId} disabled={disabled} draggable={!disabled} onClick={() => selectForEditing(field.key)}
                  onDragStart={event => startDrag(event, { key: field.key })} onDragEnd={finishDrag}>
                  <GripVertical className={styles.handle} size={17} aria-hidden="true" />
                  <span className={styles.fieldBody}>
                    <span className={styles.fieldHeading}>
                      <strong>{label}{field.required && <span className={styles.required} aria-label="必填"> *</span>}</strong>
                      <span className={styles.phase}>{phaseLabel}</span>
                    </span>
                    <span className={styles.fieldSample} aria-hidden="true"><Icon size={14} />
                      {hint}{menu && <ChevronDown size={14} className={styles.chevron} />}
                    </span>
                  </span>
                </button>
              </li>;
            })}
          </ol>}
    </section>

    <section ref={properties} tabIndex={-1} className={styles.panel} id={propertiesId} aria-label="字段属性">
      <header className={styles.panelHeading}><h2>字段属性</h2></header>
      {selected ? <div className={styles.properties}>
        <Field label="字段名称">
          <input ref={fieldNameRef} value={selected.label} maxLength={100} required disabled={disabled}
            aria-invalid={selected.key === invalidKey || undefined} onChange={event => edit({ label: event.target.value })} />
        </Field>
        <Field label="字段类型">
          <select value={selected.kind} disabled={disabled} onChange={event => edit({ kind: event.target.value as Kind })}>
            {kinds.map(kind => <option key={kind} value={kind} disabled={kind === "MATERIAL_PACKAGE" && selected.phase === "RESPONSE"}>
              {components[kind].label}
            </option>)}
          </select>
        </Field>
        <Field label="使用阶段" tip={selected.kind === "MATERIAL_PACKAGE" ? "已审核素材包仅用于下发。" : undefined}>
          <select value={selected.phase} disabled={disabled} onChange={event => edit({ phase: event.target.value as TicketField["phase"] })}>
            <option value="DISPATCH">下发</option>
            <option value="RESPONSE" disabled={selected.kind === "MATERIAL_PACKAGE"}>回传</option>
          </select>
        </Field>
        <div className={styles.requiredRow}>
          <label htmlFor={requiredId}>必填</label>
          <Switch id={requiredId} checked={selected.required} disabled={disabled} onCheckedChange={required => edit({ required })} />
        </div>
        <div className={styles.actions}>
          <button type="button" className="btn btn-sm" disabled={disabled || selectedIndex === 0}
            onClick={() => move(selectedIndex, selectedIndex - 1)}><ArrowUp size={14} aria-hidden="true" />上移</button>
          <button type="button" className="btn btn-sm" disabled={disabled || selectedIndex === fields.length - 1}
            onClick={() => move(selectedIndex, selectedIndex + 1)}><ArrowDown size={14} aria-hidden="true" />下移</button>
          <button type="button" className="btn btn-sm btn-danger" disabled={disabled} onClick={removeSelected}>
            <Trash2 size={14} aria-hidden="true" />移除</button>
        </div>
      </div> : <p className={styles.emptyProperties}>选择画布中的字段以编辑属性。</p>}
    </section>
  </div></div>;
}
