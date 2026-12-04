"use client";

import {useEffect, useState} from "react";
import {FileText, Image as ImageIcon, Music2, Video} from "lucide-react";
import {describeMedia, playableVoice, type MediaDisplay} from "@/lib/wecom-chat-media";
import styles from "./ConversationMedia.module.css";

export const mediaLabels = {image: "图片", audio: "音频", video: "视频", file: "文件"};
export const mediaIcons = {image: ImageIcon, audio: Music2, video: Video, file: FileText};

type Props = {kind: Exclude<MediaDisplay, "file">; name: string; file?: File; url?: string};

export function MediaPreview({kind, name, file, url}: Props) {
  const [enabled, setEnabled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [retryable, setRetryable] = useState(false);
  useEffect(() => {
    setSource("");
    setError("");
    setRetryable(false);
    if (!file && !enabled) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    async function load() {
      let blob: Blob;
      if (file) blob = file;
      else {
        if (!url) return;
        const response = await fetch(url, {cache: "no-store", signal: controller.signal});
        if (response.status === 401 || response.status === 403) throw new Error("当前账号无法查看此原件");
        if (response.status === 404 || response.status === 410) throw new Error("原件不存在或已过期");
        if (!response.ok) throw new Error("原件暂时无法读取");
        blob = await response.blob();
      }
      if (kind === "audio") {
        const signature = await blob.slice(0, 6).text();
        if (signature === "#!AMR\n") blob = await playableVoice(blob);
      }
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setSource(objectUrl);
    }
    void load().catch(reason => {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "预览失败");
        setRetryable(Boolean(url));
      }
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attempt, enabled, file, kind, url]);

  if (error) return <small className={styles.mediaError} role="status">{error} {retryable && <button type="button" className={styles.previewLink} onClick={() => setAttempt(i => i + 1)}>重试预览</button>}</small>;
  if (!source) {
    if (!file && !enabled) return <button type="button" className={styles.previewLink} onClick={() => setEnabled(true)}>查看{mediaLabels[kind]}</button>;
    return <small role="status">正在读取{mediaLabels[kind]}…</small>;
  }
  const fail = () => setError("当前浏览器无法预览此格式");
  return <div className={styles.preview}>
    {kind === "image" ? <img src={source} alt={name} onError={fail}/>
      : kind === "audio" ? <audio controls preload="metadata" src={source} aria-label={`播放 ${name}`} onError={fail}/>
      : <video controls playsInline preload="metadata" src={source} aria-label={`播放 ${name}`} onError={fail}/>}
  </div>;
}

export function ConversationMessageBody({message, thread, mediaEnabled, localFile}: {
  message: Record<string, unknown>; thread: Record<string, unknown>; mediaEnabled: boolean; localFile?: File;
}) {
  if (message.delivery_status === "REDACTED") return <p>（消息正文已按保留期清理）</p>;
  const bot = thread.channel === "WECOM_BOT";
  const stored: {name: string; url: string; bytes?: number; kind: MediaDisplay}[] = [];
  const base = `/api/proxy/wecom/inbox/messages/${message.id}/media`;
  const messageKind = ({IMAGE: "image", VOICE: "audio", VIDEO: "video", FILE: "file"} as const)[String(message.message_type) as "IMAGE" | "VOICE" | "VIDEO" | "FILE"];
  if (bot && Array.isArray(message.bot_media)) {
    for (const item of message.bot_media) {
      const name = String(item.filename);
      stored.push({name, bytes: Number(item.media_bytes), url: `${base}?slot=${item.slot}`, kind: describeMedia(name).display});
    }
  } else if (!bot && message.media_available && mediaEnabled && messageKind) {
    stored.push({name: String(message.media_filename || "媒体原件"), kind: messageKind, url: base});
  }
  const fileName = localFile?.name || String(message.media_filename || "");
  const kind = messageKind && messageKind !== "file" ? messageKind : fileName ? describeMedia(fileName, localFile?.type).display : messageKind;
  const Icon = mediaIcons[kind || "file"];
  const text = String(message.content || "");
  const placeholder = /^(\[发送媒体\]|\[(image|voice|video) 媒体消息：)/.test(text);
  const showText = Boolean(text && !(kind && placeholder));
  const fileSize = Number(message.media_bytes || localFile?.size);
  return <>
    {showText && <p>{text}</p>}
    {kind && <div className={styles.receipt}>
      <Icon aria-hidden="true" size={18}/><div><b>{fileName || mediaLabels[kind]}</b>
      {fileSize > 0 && <small>{mediaLabels[kind]} · {Math.ceil(fileSize / 1024)} KiB</small>}</div>
    </div>}
    {localFile && kind && kind !== "file" && <MediaPreview name={localFile.name} kind={kind} file={localFile}/>}
    {stored.map(item => <div className={styles.original} key={item.url}>
      {!localFile && item.kind !== "file" && <MediaPreview name={item.name} kind={item.kind} url={item.url}/>}
      <a className="link-blue" href={item.url}>下载 {item.name}{item.bytes ? ` · ${Math.ceil(item.bytes / 1024)} KiB` : ""}</a>
    </div>)}
    {kind && !localFile && !stored.length && <small className={styles.mediaError}>{message.direction === "OUTBOUND" ? "仅保留发送记录" : "当前没有可查看的原件"}</small>}
    {!showText && !kind && !stored.length && <p>（无正文）</p>}
  </>;
}
