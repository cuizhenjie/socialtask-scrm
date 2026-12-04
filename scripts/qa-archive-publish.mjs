import assert from "node:assert/strict";

export async function verifyArchivePublish({ pg, api, post, admin }) {
  async function employee(no, uid) {
    const who = (await pg.query("INSERT INTO people(person_no,name,person_type) VALUES($1,$1,'author') RETURNING id", [no])).rows[0].id;
    if (uid) await pg.query("INSERT INTO social_accounts(person_id,platform,nickname,external_uid,profile_url) VALUES($1,'douyin',$2,$3,'https://example.org/profile')", [who,no,uid]);
    const credentials = { username:no, password:"local-publish-fixture-password" };
    await post("people/" + who + "/credentials",admin,credentials);
    const token = (await post("auth/login",null,credentials)).access_token;
    return { id:who, token };
  }
  async function task(no, assignee) {
    return (await pg.query("INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json) VALUES($1,$1,'PUBLISH',$2,now()+interval '1 day','{}') RETURNING id",
      [no,assignee.id])).rows[0].id;
  }
  async function archive(externalWorkId, authorUid) {
    const url = "https://www.douyin.com/video/" + externalWorkId;
    await post("governance/import",admin,{platform:"douyin",works:[{ externalWorkId,authorUid,url }],
      comments:[{ externalWorkId,externalCommentId:"first",nickname:"访客",content:"保留的原始评论" }]});
    const [work] = await api("works?q=" + externalWorkId, { token:admin });
    return { id:work.id,url };
  }
  const send = (t, person, work, expected) => post("tasks/" + t + "/submissions",person.token,{ payload:{ work_url:work.url } },expected);
  const read = (path, token = admin) => api(path,{ token });
  const owner = await employee("qa-publish-archive-owner", "qa-verified-publisher");
  const other = await employee("qa-publish-archive-other", null);
  const source = await archive("741000333","qa-verified-publisher");
  const ownedTask = await task("qa-bind-author", owner), foreignTask = await task("qa-wrong-author", other);
  const preexisting = await task("qa-published-before-source",other);
  const earlierUrl = "https://www.douyin.com/video/qa-existing-publication";
  await send(preexisting,other,{ url:earlierUrl });
  const mismatch = await post("governance/import",admin,{platform:"douyin",works:[
    { externalWorkId:"qa-existing-publication",url:earlierUrl,authorUid:"qa-verified-publisher" },
  ]},409);
  assert.match(mismatch.error,/作品作者 ID/);
  assert.match((await send(foreignTask,other,source,409)).error,/其他人员/);
  assert.match((await send(foreignTask,other,{ url:"https://m.douyin.com/?modal_id=741000333" },409)).error,/其他人员/);
  assert.deepEqual(await read("works/" + source.id + "/publish-claims"), []);
  const submitted = await send(ownedTask,owner,{ url:"https://www.iesdouyin.com/share/video/741000333/?from=share" });
  assert.equal(Number(submitted.work_id),Number(source.id));
  assert.equal(submitted.status,"SUBMITTED");
  const second = await task("qa-duplicate-work", owner);
  assert.match((await send(second,owner,source,409)).error,/其他任务/);
  await api("tasks/" + ownedTask,{ method:"DELETE",token:admin });
  assert.equal((await read("works/" + source.id + "/comments")).length,1);
  assert.match((await send(second,owner,source,409)).error,/其他任务/);
  assert.equal((await read("works?workId=" + source.id))[0].task_id,null);
  assert.match((await send(second,owner,{url:"https://www.douyin.com/user/archive-owner?modal_id=741000333"},409)).error,/其他任务/);
  const oldShare = "https://www.douyin.com/share/archived-link";
  await pg.query("INSERT INTO works(author_person_id,work_url,url_hash) VALUES($1,$2::text,encode(sha256(convert_to($2::text,'UTF8')),'hex'))",[owner.id,oldShare]);
  assert.match((await send(second,owner,{ url:oldShare + "?from=employee" },409)).error,/其他任务/);
  await post("governance/import",admin,{platform:"douyin",works:[{ externalWorkId:"archive-publish-modal",authorUid:"qa-verified-publisher",
    url:"https://www.douyin.com/?from=collector&modal_id=archive-modal" }]});
  const [modal] = await read("works?q=archive-publish-modal");
  assert.equal(Number((await send(second,owner,{ url:"https://www.douyin.com/video/archive-modal?from=employee" })).work_id),Number(modal.id));
  const shortTask = await task("qa-short-publish",owner);
  await send(shortTask,owner,{ url:"https://v.douyin.com/opaque-share/" },400);
  await post("governance/import",admin,{platform:"douyin",works:[{externalWorkId:"741000111",authorUid:"qa-verified-publisher",url:"https://v.douyin.com/opaque-share/"}]});
  const [short] = await read("works?q=741000111");
  await send(foreignTask,other,{url:"https://www.douyin.com/?modal_id=741000111"},409);
  assert.equal(Number((await send(shortTask,owner,{url:"https://www.douyin.com/video/741000111"})).work_id),Number(short.id));
  await pg.query("INSERT INTO works(author_person_id,work_url,url_hash) SELECT $1,u,encode(sha256(convert_to(u,'UTF8')),'hex') FROM unnest($2::text[]) u",
    [owner.id, ["https://www.douyin.com/video/741000222","https://www.douyin.com/?modal_id=741000222"]]);
  assert.match((await send(foreignTask,other,{url:"https://www.iesdouyin.com/share/video/741000222/"},409)).error,/多个历史档案/);

  const uncertain = await archive("prior-captured-unbound",null);
  const unknownTask = await task("qa-confirm-author",other);
  assert.match((await send(unknownTask,other,uncertain,409)).error,/归属申请/);
  await send(unknownTask,other,uncertain,409);
  const path = "works/" + uncertain.id + "/publish-claims";
  const requests = await read(path);
  assert.equal(requests.length,1);
  assert.equal(requests[0].task_no,"qa-confirm-author");
  assert.equal(requests[0].work_url,uncertain.url);
  const review = path + "/" + requests[0].id + "/review";
  const approve = { decision:"APPROVED",reason:"管理员核验本工单的原始发布凭证" };
  await post(review,other.token,approve,403);
  const competingTask = await task("qa-competing-archive-claim",owner);
  await send(competingTask,owner,uncertain,409);
  const competing = (await read(path)).find(req => req.task_no === "qa-competing-archive-claim");
  await post(review,admin,approve);
  await post(review,admin,approve,409);
  assert.match((await post(path + "/" + competing.id + "/review",admin,approve,409)).error,/其他有效/);
  const confirmed = await send(unknownTask,other,uncertain);
  assert.equal(confirmed.status,"SUBMITTED");
  assert.equal(Number(confirmed.work_id),Number(uncertain.id));
  assert.equal((await read("works/" + uncertain.id + "/comments"))[0].content,"保留的原始评论");
  await send(competingTask,owner,uncertain,409);
  await pg.query("UPDATE tasks SET status='REWORK',assignee_id=$2,assignee_version=assignee_version+1 WHERE id=$1",[unknownTask,owner.id]);
  assert.match((await send(unknownTask,owner,uncertain,409)).error,/其他人员/);

  const changing = await archive("prior-captured-reassigned","not-yet-mapped");
  const reassignedTask = await task("qa-reassigned-author",other);
  await send(reassignedTask,other,changing,409);
  const stale = (await read("works/" + changing.id + "/publish-claims"))[0];
  await pg.query("UPDATE tasks SET assignee_id=$2,assignee_version=assignee_version+1,version=version+1 WHERE id=$1", [reassignedTask,owner.id]);
  await post("works/" + changing.id + "/publish-claims/" + stale.id + "/review",admin,approve,409);
  await send(reassignedTask,owner,changing,409);
  const fresh = (await read("works/" + changing.id + "/publish-claims"))[0];
  await post("works/" + changing.id + "/publish-claims/" + fresh.id + "/review",admin,{ decision:"REJECTED",reason:"无法确认该执行人的发布归属" });
  assert.match((await send(reassignedTask,owner,changing,409)).error,/驳回/);
  assert.equal((await read("tasks/" + reassignedTask)).status,"PENDING");
  const reserved = await archive("741000444","later-active-uid");
  const approvedTask = await task("qa-manually-reserved",other), laterTask = await task("qa-later-bound",owner);
  await send(approvedTask,other,reserved,409);
  const claimPath = "works/" + reserved.id + "/publish-claims";
  const [reservation] = await read(claimPath);
  await post(claimPath + "/" + reservation.id + "/review",admin,approve);
  await pg.query("INSERT INTO social_accounts(person_id,platform,nickname,external_uid,profile_url) VALUES($1,'douyin','新绑定','later-active-uid','https://example.org/later')",[owner.id]);
  assert.match((await send(laterTask,owner,{url:"https://www.douyin.com/?modal_id=741000444"},409)).error,/有效归属确认/);
  assert.equal((await read("works?workId=" + reserved.id))[0].task_id,null);
  console.log("PASS collected-before-publication: verified author adoption, preserved comments, wrong owner, bound and deleted URL protection, single-use admin review and stale claims");
}
