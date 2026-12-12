"use client";
import {useEffect,useState,useCallback,useRef} from "react";
import {api,type RecordRow} from "./api";
// A null path waits for linked filters to be read from the URL.
export function useRows(path:string|null,keyword?:string){
  const [result,setResult]=useState<{path:string;rows:RecordRow[];error:string}|null>(null);
  const [loading,setLoading]=useState(true);
  const previousKeyword=useRef<string|undefined>(undefined);
  const refresh=useRef<(()=>Promise<void>)|null>(null);
  // A mutation or a directory sync may finish after the user changes filters.
  const reload=useCallback(async()=>{await refresh.current?.();},[]);
  useEffect(()=>{
    if(path===null)return;
    let active:AbortController|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const load=async()=>{
      clearTimeout(timer);
      active?.abort();
      const request=new AbortController();
      active=request;
      setLoading(true);
      try {
        const rows=await api<RecordRow[]>(path,{signal:request.signal});
        if(!request.signal.aborted)setResult({path,rows,error:""});
      } catch(e) {
        if(!request.signal.aborted)setResult({path,rows:[],error:(e as Error).message});
      } finally {
        if(!request.signal.aborted)setLoading(false);
      }
    };
    refresh.current=load;
    const typing=keyword&&previousKeyword.current!==undefined&&previousKeyword.current!==keyword;
    previousKeyword.current=keyword;
    if(typing){
      setLoading(true);
      timer=setTimeout(load,220);
    }else void load();
    return ()=>{
      refresh.current=null;
      clearTimeout(timer);
      active?.abort();
    };
  },[path,keyword]);
  const current=result?.path===path?result:null;
  return {rows:current?.rows??[],loading:!current||loading,error:loading?"":current?.error??"",reload};
}
export function useAction(){
  const[busy,setBusy]=useState(false);const[error,setError]=useState("");const[message,setMessage]=useState("");
  async function run<T>(fn:()=>Promise<T>,success="操作成功"){
    setBusy(true);setError("");setMessage("");try{const result=await fn();setMessage(success);return result;}catch(e){setError((e as Error).message);return null;}finally{setBusy(false);}}
  function reset(){setError("");setMessage("");}
  return {busy,error,message,run,reset};
}
