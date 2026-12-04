import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {fileURLToPath} from "node:url";

export async function verifyKfReplies({pg,api,post,admin,workerToken,corp,restartApp,base,password}){
  const sends=[];
  const account="wk_fixture_kf", external="wm_fixture_kf_peer", secret="fixture-service-account-secret";
  let page=0, mode="accept";
  const server=createServer(async(req,res)=>{
    const {pathname,searchParams}=new URL(req.url,"http://localhost");
    const reply=(data,code=200)=>{res.writeHead(code,{"Content-Type":"application/json"});res.end(JSON.stringify(data));};
    if(pathname==="/cgi-bin/gettoken"){
      if(searchParams.get("corpsecret")!==secret||searchParams.get("corpid")!==corp)return reply({errcode:40001});
      return reply({errcode:0,access_token:"fixture-kf-token",expires_in:7200});
    }
    if(searchParams.get("access_token")!=="fixture-kf-token")return reply({errcode:40014});
    const parts=[];for await(const part of req)parts.push(part);
    const body=JSON.parse(Buffer.concat(parts).toString());
    if(body.open_kfid!==account)return reply({errcode:40015});
    if(pathname==="/cgi-bin/kf/sync_msg"){
      const send_time=Math.floor(Date.now()/1000)-3;
      if(page===0){
        page++;return reply({errcode:0,has_more:1,next_cursor:"page-1",msg_list:[{msgid:"in1",open_kfid:account,external_userid:external,
          send_time,origin:3,msgtype:"text",text:{content:"客户咨询"}}]});
      }
      if(page===2 && body.cursor==="page-2"){
        return reply({errcode:0,has_more:0,next_cursor:"page-3",msg_list:[{msgid:"in-ui",open_kfid:account,
          external_userid:"wm_kf_ui_fixture",send_time,origin:3,msgtype:"text",text:{content:"浏览器客户咨询"}}]});
      }
      if(body.cursor!=="page-1")return reply({errcode:40003});
      page++;return reply({errcode:0,has_more:0,next_cursor:"page-2",msg_list:[{msgid:"fail1",send_time,origin:4,msgtype:"event",
        event:{event_type:"msg_send_fail",open_kfid:account,external_userid:external,fail_msgid:sends[0].msgid,fail_type:10}}]});
    }
    if(pathname!=="/cgi-bin/kf/send_msg"||![external,"wm_kf_ui_fixture"].includes(body.touser)||!body.text?.content)return reply({errcode:40001});
    sends.push(body);
    return mode==="unknown"?reply({},504):reply({errcode:0,msgid:body.msgid});
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  try{
    await restartApp("false",{WECOM_KF_ENABLED:"true",WECOM_KF_AUTHORIZED:"true",WECOM_KF_SECRET:secret,WECOM_KF_ACCOUNT_ID:account,
      QA_WECOM_ORIGIN:"http://127.0.0.1:"+server.address().port,NODE_OPTIONS:"--require "+JSON.stringify(fileURLToPath(new URL("./wecom-transport-preload.cjs",import.meta.url)))});
    const {processed,has_more}=await post("kf/sync",admin,{confirm:true});
    assert.equal(processed,1);assert.equal(has_more,true);
    const [peer]=await api("kf/conversations",{token:admin});
    assert.ok(peer.last_customer_message_at);assert.ok(!JSON.stringify(peer).includes(external));
    const customer=await post("customers",admin,{nickname:"客服关联客户",platform:"kf-test",externalUid:"kf-qa-id"});
    const link="kf/conversations/"+peer.peer_key+"/customer";
    await api(link,{method:"PUT",token:workerToken,body:{customerId:customer.id,previousCustomerId:null},expected:403});
    await api(link,{method:"PUT",token:admin,body:{customerId:customer.id,previousCustomerId:null}});
    assert.equal((await api("kf/conversations?customerId="+customer.id,{token:admin}))[0].customer_name,"客服关联客户");
    const command={content:"这是客服回复",requestId:randomUUID()};
    const prefix="kf/conversations/"+peer.peer_key;
    await post(prefix+"/reply",workerToken,command,403);
    const results=await Promise.all([post(prefix+"/reply",admin,command),post(prefix+"/reply",admin,command)]);
    assert.equal(results[0].id,results[1].id);
    assert.equal((await post(prefix+"/reply",admin,command)).reply_state,"ACCEPTED");
    assert.equal(sends.length,1);
    await post(prefix+"/reply",admin,{...command,content:"变更内容"},409);
    await post(prefix+"/reply",admin,{...command,content:"边".repeat(700)},400);
    await pg.exec("UPDATE kf_sync_state SET last_attempt_at=now()-interval '2 minutes'");
    await post("kf/sync",admin,{confirm:true});
    const rows=await api(prefix+"/messages",{token:admin});
    assert.equal(rows.find(m=>m.id===results[0].id).reply_state,"FAILED");
    assert.ok(!JSON.stringify(rows).includes(external));
    mode="unknown";
    const uncertain={content:"未知回执",requestId:randomUUID()};
    assert.equal((await post(prefix+"/reply",admin,uncertain)).reply_state,"UNKNOWN");
    assert.equal((await post(prefix+"/reply",admin,uncertain)).reply_state,"UNKNOWN");
    assert.equal(sends.length,2);
    mode="accept";
    for(let n=0;n<4;n++)await post(prefix+"/reply",admin,{content:"服务回复 "+n,requestId:randomUUID()});
    await post(prefix+"/reply",admin,{content:"额度外",requestId:randomUUID()},409);
    await pg.exec("UPDATE kf_messages SET message_at=now()-interval '49 hours' WHERE origin=3");
    await post(prefix+"/reply",admin,{content:"窗口外",requestId:randomUUID()},409);
    assert.equal(sends.length,6);
    if(process.env.SOCIALTASK_FULL_UI_QA==="1" || process.env.SOCIALTASK_KF_UI_QA==="1"){
      await pg.exec("UPDATE kf_sync_state SET last_attempt_at=now()-interval '2 minutes'");
      await post("kf/sync",admin,{confirm:true});
      const uiPeer=(await api("kf/conversations",{token:admin})).find(r=>r.peer_key!==peer.peer_key);
      const uiCustomer=await post("customers",admin,{nickname:"浏览器客服档案",externalUid:"kf-ui-verified"});
      const browser=spawn("python3",[fileURLToPath(new URL("./qa-kf-replies-ui.py",import.meta.url))],{stdio:["pipe","inherit","inherit"]});
      browser.stdin.end(JSON.stringify({base,password,peer:uiPeer.peer_key,customerId:uiCustomer.id,customerName:uiCustomer.nickname}));
      assert.equal((await once(browser,"exit"))[0],0,"微信客服回复浏览器验收");
      assert.equal(sends.at(-1).touser,"wm_kf_ui_fixture");
    }
    console.log("PASS 微信客服来信、并发幂等回复、拒收事件、未知结果、48 小时与五条配额");
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
