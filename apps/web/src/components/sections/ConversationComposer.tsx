"use client";

import {useEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent} from "react";
import {Paperclip, Send, Smile, X} from "lucide-react";
import {Popover} from "radix-ui";
import {describeMedia, prepareVoice, type WecomMediaType} from "@/lib/wecom-chat-media";
import {MediaPreview, mediaIcons, mediaLabels} from "./ConversationMedia";
import styles from "./ConversationMedia.module.css";

export type ReplyContent = {type: "text"; text: string} | {type: WecomMediaType; file: File};
export type ReplyDraft = {
  text: string;
  file: File | null;
  sending?: boolean;
  notice?: {message: string; error?: boolean};
};
export const emptyReplyDraft: ReplyDraft = {text: "", file: null};
const emojiChoices = [
  ["😀", "开心"], ["😊", "微笑"], ["😂", "笑哭"], ["🥳", "庆祝"], ["🤔", "思考"], ["😅", "汗颜"],
  ["👍", "赞"], ["👌", "好的"], ["👏", "鼓掌"], ["🤝", "握手"], ["🙏", "感谢"], ["💪", "加油"],
  ["❤️", "爱心"], ["🎉", "礼花"], ["🌹", "玫瑰"], ["✅", "完成"], ["👀", "关注"], ["☕", "咖啡"],
];

type Props = {
  draft: ReplyDraft;
  canCompose: boolean;
  mediaEnabled: boolean;
  unavailableReason: string;
  bot: boolean;
  group: boolean;
  onEdit: (change: Partial<Pick<ReplyDraft, "text" | "file">>) => void;
  onSend: (content: ReplyContent) => void;
};

export function ConversationComposer({draft, canCompose, mediaEnabled, unavailableReason, bot, group, onEdit, onSend}: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const nextCaret = useRef<number | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [conversion, setConversion] = useState<{original: File; voice: File | null} | null>(null);
  const file = draft.file;
  const media = describeMedia(file?.name || "", file?.type);
  const AttachmentIcon = mediaIcons[media.display];
  const canEdit = canCompose && !draft.sending;
  const canAttach = canEdit && mediaEnabled;
  const generalLimit = bot ? 4 : 5;
  const text = draft.text.trim();
  const textBytes = new TextEncoder().encode(text).length;
  const shouldConvert = Boolean(canCompose && mediaEnabled && file && media.display === "audio" && file.size > 5 && file.size <= 16 * 1024 * 1024);
  useEffect(() => {
    if (!file || !shouldConvert) return;
    let active = true;
    void prepareVoice(file).then(voice => {if (active) setConversion({original: file, voice});});
    return () => { active = false; };
  }, [file, shouldConvert]);
  const converting = shouldConvert && conversion?.original !== file;
  const voice = conversion?.original === file ? conversion?.voice : null;
  const sendType = media.display === "audio" ? (voice ? "voice" : "file") : media.type;
  const limitMiB = sendType === "image" || sendType === "voice" ? 2 : generalLimit;
  const description = converting ? "正在准备语音…" : sendType === "voice" ? "企微语音" : sendType === "file" && media.display !== "file" ? `${mediaLabels[media.display]} · 以文件发送` : mediaLabels[media.display];
  let invalid = "";
  if (file) {
    if (!mediaEnabled) invalid = "当前通道未开启媒体发送，请移除附件后发送文字。";
    else if (file.size <= 5) invalid = "附件至少需要 6 字节。";
    else if (!converting && (voice || file).size > limitMiB * 1024 * 1024) invalid = `${mediaLabels[media.display]}上限为 ${limitMiB} MiB，请选择较小的附件。`;
  } else if (textBytes > 2048) {
    invalid = "文字超过 2048 UTF-8 字节，请缩短后发送。";
  }
  const canSend = canEdit && !invalid && !converting && Boolean(file || text);
  const sendLabel = file ? (group ? "发送附件至群聊" : "发送附件") : group ? "发送至群聊" : bot ? "发送机器人消息" : "发送应用消息";

  function attach(files: FileList | null) {
    if (!canAttach || !files?.length) return;
    if (files.length > 1) {setAttachmentError("请每次选择一个附件。"); return;}
    setAttachmentError("");
    onEdit({file: files[0]});
  }
  function dragOver(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canAttach ? "copy" : "none";
    setDragging(canAttach);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSend) {setAttachmentError(""); onSend(file ? {type: sendType, file: voice || file} : {type: "text", text});}
  }
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || file || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    if (canSend && !event.repeat) event.currentTarget.form?.requestSubmit();
  }
  function insertEmoji(emoji: string) {
    const start = input.current?.selectionStart ?? draft.text.length;
    const end = input.current?.selectionEnd ?? start;
    const updated = draft.text.slice(0, start) + emoji + draft.text.slice(end);
    if (updated.length > 1000) {setAttachmentError("回复最多 1000 个字符。"); return;}
    setAttachmentError("");
    nextCaret.current = start + emoji.length;
    onEdit({text: updated});
    setEmojiOpen(false);
  }
  return <form className={`message-composer ${dragging ? styles.dropActive : ""}`} onSubmit={submit} aria-label="回复会话"
    onDragOver={dragOver} onDragLeave={event => {if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);}}
    onDrop={event => {if (event.dataTransfer.types.includes("Files")) {event.preventDefault(); setDragging(false); attach(event.dataTransfer.files);}}}>
    <div className="composer-inner"><div className="composer-box">
      {file && <><div className="composer-attachment">
        <AttachmentIcon size={18} aria-hidden="true"/>
        <span><strong title={file.name}>{file.name}</strong><small>{description} · {Math.ceil(file.size / 1024)} KiB</small></span>
        <button type="button" className="icon-btn" aria-label="移除附件" disabled={draft.sending} onClick={() => {setAttachmentError(""); onEdit({file:null});}}><X size={16}/></button>
      </div>{!invalid && media.display !== "file" && <div className={styles.draftPreview}><MediaPreview key={file.lastModified + file.name} name={file.name} file={file} kind={media.display}/></div>}</>}
      <textarea ref={input} aria-label="回复内容" maxLength={1000} rows={2} value={draft.text} disabled={!canCompose}
        readOnly={draft.sending} aria-describedby="composer-hint" onChange={event => {setAttachmentError(""); onEdit({text:event.target.value});}}
        onKeyDown={handleKey} onPaste={event => {if (event.clipboardData.files.length) {event.preventDefault(); if (canAttach) attach(event.clipboardData.files); else setAttachmentError("当前通道无法添加附件。");}}}
        placeholder={canCompose ? (group ? "输入发送至当前群聊的消息…" : "输入消息…") : "当前会话只读"}/>
      <div className="composer-tools">
        <Popover.Root open={emojiOpen && canEdit} onOpenChange={setEmojiOpen}>
          <Popover.Trigger asChild><button type="button" className="icon-btn" aria-label="插入表情" title="插入表情" disabled={!canEdit}><Smile size={19}/></button></Popover.Trigger>
          <Popover.Portal><Popover.Content className={styles.emojiPanel} aria-label="选择表情" side="top" align="start" sideOffset={8}
            onCloseAutoFocus={event => {
              if (nextCaret.current === null) return;
              event.preventDefault(); input.current?.focus(); input.current?.setSelectionRange(nextCaret.current, nextCaret.current); nextCaret.current = null;
            }}>
            {emojiChoices.map(([emoji, label]) => <button key={emoji} type="button" aria-label={`${label} ${emoji}`} title={label} onClick={() => insertEmoji(emoji)}>{emoji}</button>)}
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        {mediaEnabled && <>
          <input ref={picker} hidden type="file" aria-label="选择媒体" disabled={!canAttach} onChange={event => {attach(event.currentTarget.files); event.currentTarget.value="";}}/>
          <button type="button" className="icon-btn composer-add" aria-label="添加附件" title="添加图片、音频、视频或文件" disabled={!canAttach} onClick={() => picker.current?.click()}><Paperclip size={18}/></button>
        </>}
        <span className="composer-hint" id="composer-hint">{!canCompose ? unavailableReason : file && text ? "点击发送附件，文字保留在输入框中。" : file ? `点击发送附件 · 上限 ${limitMiB} MiB` : "Enter 发送 · Shift + Enter 换行"}</span>
        {!file && textBytes > 0 && <small className="composer-count">{textBytes}/2048 B</small>}
        <button type="submit" className="btn btn-primary composer-send" aria-label={sendLabel} disabled={!canSend} aria-busy={Boolean(draft.sending)}><Send size={15}/>{file ? (group ? "发送附件至群聊" : "发送附件") : group ? "发送至群聊" : "发送"}</button>
      </div></div>
      {invalid || attachmentError ? <p className="composer-notice error" role="alert">{invalid || attachmentError}</p>
        : draft.notice && <p className={`composer-notice ${draft.notice.error ? "error" : ""}`} role={draft.notice.error ? "alert" : "status"}>{draft.notice.message}</p>}
    </div>
  </form>;
}
