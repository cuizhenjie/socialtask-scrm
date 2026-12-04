export type WecomMediaType = "image" | "voice" | "video" | "file";
export type MediaDisplay = "image" | "audio" | "video" | "file";

export function describeMedia(name: string, mime = "") {
  const extension = name.split(".").at(-1)?.toLowerCase();
  const isAmr = extension === "amr" || /^(audio\/(x-)?amr(-nb)?|voice\/amr)$/i.test(mime);
  if (isAmr) return {display: "audio", type: "voice"} as const;
  if (/^audio\//.test(mime) || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.test(name)) return {display: "audio", type: "file"} as const;
  if (/^image\/(jpeg|png)$/.test(mime) || /\.(jpe?g|png)$/i.test(name)) return {display: "image", type: "image"} as const;
  if (mime === "video/mp4" || extension === "mp4") return {display: "video", type: "video"} as const;
  if (/^video\//.test(mime) || /\.(mov|webm|m4v)$/i.test(name)) return {display: "video", type: "file"} as const;
  if (/\.(gif|webp|avif)$/i.test(name)) return {display: "image", type: "file"} as const;
  return {display: "file", type: "file"} as const;
}

type CodecRequest = {command: "encode"; samples: Float32Array; sampleRate: number} | {command: "decode"; buffer: Uint8Array};

// Release the worker and its codec heap at the end of each operation.
function runCodec(command: CodecRequest): Promise<Uint8Array | Float32Array> {
  const worker = new Worker(new URL("./wecom-chat-voice.worker.ts", import.meta.url));
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(), 10000);
    function finish(data?: Uint8Array | Float32Array) {
      clearTimeout(timeout);
      worker.terminate();
      if (data?.length) resolve(data);
      else reject(new Error("语音格式无法转换"));
    }
    worker.onmessage = event => finish(event.data.amr);
    worker.onerror = () => finish();
    worker.onmessageerror = () => finish();
    worker.postMessage(command);
  });
}

async function encodeVoice(file: File): Promise<File | null> {
  try {
    if (describeMedia(file.name, file.type).type === "voice") {
      if (file.size > 6 + 3000 * 32) return null;
      const bytes = new Uint8Array(await file.arrayBuffer());
      return amrFrames(bytes) ? file : null;
    }
    if (!await shortAudio(file)) return null;
    const decoder = new OfflineAudioContext(1, 1, 8000);
    const audio = await decoder.decodeAudioData(await file.arrayBuffer());
    if (audio.duration > 60 || audio.duration <= 0) return null;
    // The encoder consumes 160-sample frames and needs one lookahead sample.
    const mono = new Float32Array(Math.ceil(audio.length / 160) * 160 + 1);
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) mono[i] += samples[i] / audio.numberOfChannels;
    }
    const encoded = await runCodec({command: "encode", samples: mono, sampleRate: audio.sampleRate});
    if (!(encoded instanceof Uint8Array) || !amrFrames(encoded)) return null;
    const stem = file.name.replace(/\.[^.]+$/, "") || "voice";
    return new File([Uint8Array.from(encoded)], `${stem}.amr`, {type: "audio/amr"});
  } catch {
    return null;
  }
}

// Read duration without expanding an entire compressed recording into PCM.
function shortAudio(file: File): Promise<boolean> {
  const element = document.createElement("audio");
  const url = URL.createObjectURL(file);
  return new Promise(resolve => {
    const timer = window.setTimeout(() => finish(false), 5000);
    function finish(short: boolean) {
      clearTimeout(timer);
      element.onloadedmetadata = element.onerror = null;
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
      resolve(short);
    }
    element.onloadedmetadata = () => finish(element.duration > 0 && element.duration <= 60);
    element.onerror = () => finish(false);
    element.preload = "metadata";
    element.src = url;
  });
}

function amrFrames(bytes: Uint8Array): number {
  if (new TextDecoder().decode(bytes.subarray(0, 6)) !== "#!AMR\n") return 0;
  const frameBytes = [13, 14, 16, 18, 20, 21, 27, 32, 6];
  let offset = 6, frames = 0;
  while (offset < bytes.length) {
    const length = frameBytes[(bytes[offset] >> 3) & 15];
    if (!length || ++frames > 3000) return 0;
    offset += length;
  }
  return offset === bytes.length ? frames : 0;
}

const conversions = new WeakMap<File, Promise<File | null>>();
export function prepareVoice(file: File) {
  const existing = conversions.get(file);
  if (existing) return existing;
  const prepared = encodeVoice(file);
  conversions.set(file, prepared);
  return prepared;
}

export async function playableVoice(blob: Blob) {
  // AMR-NB uses at most 32 bytes per 20 ms frame. The workbench accepts 60-second clips.
  if (blob.size > 6 + 3000 * 32) throw new Error("语音超过本地预览上限");
  const buffer = new Uint8Array(await blob.arrayBuffer());
  if (!amrFrames(buffer)) throw new Error("当前语音格式无法预览");
  const samples = await runCodec({command: "decode", buffer});
  if (!(samples instanceof Float32Array)) throw new Error("无法播放此语音");
  const pcm = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(pcm);
  const ascii = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  ascii(0, "RIFF"); view.setUint32(4, pcm.byteLength - 8, true);
  ascii(8, "WAVEfmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([pcm], {type: "audio/wav"});
}
