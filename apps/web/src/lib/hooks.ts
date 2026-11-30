"use client";
import {useEffect,useState,useCallback,useRef} from "react";
import {api,type RecordRow} from "./api";
export function useRows(path:string){
  const [result,setResult]=useState<{path:string;rows:RecordRow[];error:string}|null>(null);
  const [loading,setLoading]=useState(true);
  const request=useRef(0);
  const reload=useCallback(async()=>{
    const version=++request.current;
    setLoading(true);
    try {
      const rows=await api<RecordRow[]>(path);
      if(version===request.current)setResult({path,rows,error:""});
    } catch(e) {
      if(version===request.current)setResult({path,rows:[],error:(e as Error).message});
    } finally {
      if(version===request.current)setLoading(false);
    }
  },[path]);
  useEffect(()=>{void reload();return ()=>{request.current++;};},[reload]);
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
