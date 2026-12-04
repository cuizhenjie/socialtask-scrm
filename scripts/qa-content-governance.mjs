import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

export async function verifyContentGovernance({ pg, api, post, admin, workerToken }) {
  const get = path => api(path, { token: admin });
  const upload = (data, expected) => post("governance/import", admin, data, expected);
  const page = { platform: "douyin",
    works: [{ externalWorkId: "archive-old-work", title: "藏于历史的答疑", authorName: "渠道作者",
      url: "https://www.douyin.com/video/archive-old-work", publishedAt: "2026-01-15T12:00:00+08:00" }],
    comments: [{ externalWorkId: "archive-old-work", externalCommentId: "archive-c", authorUid: "archive-uid",
      nickname: "同名测试", content: "咨询样本 A", url: "https://www.douyin.com/video/archive-old-work?comment=1" }] };
  await post("governance/import", workerToken, page, 403);
  for (const signature of ["socialtask_import_content_page(bigint,text,jsonb,jsonb)","socialtask_link_comment_customer(bigint,bigint,bigint)"]) {
    assert.ok((await pg.query("SELECT NOT has_function_privilege('anon',$1,'execute') AS denied", [signature])).rows[0].denied);
  }
  await upload({ ...page, works: [{ ...page.works[0], url: "javascript:alert(1)" }] }, 400);
  assert.deepEqual(await upload(page), { work_count: 1, comment_count: 1 });
  await upload(page);
  const [work] = await get("works?q=" + encodeURIComponent("藏于历史的答疑"));
  assert.ok(work.id && work.author_name === "渠道作者" && Number(work.comment_count) === 1);
  const [comment] = await get("comments?q=archive-c");
  assert.equal(comment.work_id, work.id);
  assert.equal((await get("comments?workId=" + work.id)).length, 1);
  await upload({ platform: "douyin", comments: [{ ...page.comments[0], content: "咨询样本 B" }] });
  assert.equal((await get("comments?commentId=" + comment.id))[0].content, "咨询样本 B");
  await upload({ platform: "douyin", works: [{ externalWorkId: "rollback-work", url: "https://example.org/rollback" }],
    comments: [{ ...page.comments[0], externalWorkId: "missing-work" }] }, 409);
  assert.deepEqual(await get("works?q=rollback-work"), []);
  await upload({ platform: "douyin", comments: [{ ...page.comments[0], authorUid: "unrelated-uid" }] }, 409);
  const create = async (no, nickname) => (await pg.query("INSERT INTO customers(customer_no,nickname) VALUES($1,$2) RETURNING id",
    [no, nickname])).rows[0].id;
  const customer = await create("qa-archive-customer", "目标客户");
  const unrelated = await create("qa-archive-unrelated", "同名测试");
  await pg.query("INSERT INTO customer_channel_profiles(customer_id,platform,external_uid,nickname) VALUES($1,'douyin','archive-uid','旧昵称')", [customer]);
  let matches = await get("comments/" + comment.id + "/customers");
  assert.deepEqual(matches.map(row => Number(row.id)), [Number(customer)]);
  assert.equal(matches[0].linked, false);
  assert.equal(matches[0].comment_author, true);
  assert.deepEqual(await get("comments?customerId=" + unrelated), []);
  assert.equal((await get("comments?customerId=" + customer))[0].id, comment.id);
  await post("comments/" + comment.id + "/customer", admin, { customerId: Number(customer) });
  await post("comments/" + comment.id + "/customer", admin, { customerId: Number(customer) });
  matches = await get("comments/" + comment.id + "/customers");
  assert.equal(matches[0].linked, true);
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM customer_sources WHERE comment_id=$1 AND customer_id=$2", [comment.id,customer])).rows[0].n, 1);
  await upload({ platform: "other", works: [{ ...page.works[0], url: "https://example.org/other-archive" }],
    comments: [{ ...page.comments[0], content: "另一个公域平台" }] });
  const [otherComment] = await get("comments?platform=other&q=archive-c");
  assert.notEqual(otherComment.work_id, work.id);
  assert.deepEqual(await get("comments/" + otherComment.id + "/customers"), []);
  // Existing internally recorded works are enriched by permalink without losing their author or review status.
  const author = (await pg.query("INSERT INTO people(person_no,name,person_type) VALUES ('archive-old-author','历史作者','author') RETURNING id")).rows[0].id;
  const legacyUrl = "https://www.douyin.com/video/legacy-work";
  const legacy = (await pg.query("INSERT INTO works(author_person_id,work_url,url_hash,verify_status) VALUES($1,$2::text,encode(sha256(convert_to($2::text,'UTF8')),'hex'),'VERIFIED') RETURNING id", [author, legacyUrl])).rows[0].id;
  await upload({ platform: "douyin", works: [{ externalWorkId: "legacy-source-id", url: legacyUrl + "?from=share" }] });
  const [enriched] = await get("works?q=legacy-source-id");
  assert.equal(Number(enriched.id), Number(legacy));
  assert.equal(enriched.work_url, legacyUrl);
  assert.equal(enriched.verify_status, "VERIFIED");
  await upload({ platform:"douyin", works:[
    { externalWorkId:"query-link-1", url:"https://www.douyin.com/?modal_id=1" },
    { externalWorkId:"query-link-2", url:"https://www.douyin.com/?modal_id=2" },
  ] });
  assert.equal((await get("works?q=query-link-")).length, 2);
  const workOwner = await create("qa-archive-owner", "目标客户");
  await pg.query("INSERT INTO customer_channel_profiles(customer_id,platform,external_uid) VALUES($1,'douyin','archive-owner-uid')", [workOwner]);
  await upload({ platform: "douyin", works: [{ ...page.works[0], authorUid: "archive-owner-uid" }] });
  matches = await get("comments/" + comment.id + "/customers");
  assert.equal(matches.length, 2);
  assert.ok(matches.find(m => Number(m.id) === Number(customer) && m.linked && m.comment_author && !m.work_author));
  assert.ok(matches.find(m => Number(m.id) === Number(workOwner) && !m.linked && !m.comment_author && m.work_author));
  assert.equal((await get("comments?customerId=" + workOwner + "&commentId=" + comment.id))[0].id, comment.id);
  await upload({ platform: "douyin", works: [{ ...page.works[0], authorUid: "another-owner" }] }, 409);
  // Historical records beyond the legacy 500-row limit remain searchable by server filters and cursor.
  const more = Array.from({ length: 500 }, (_,i) => ({ ...page.comments[0], externalCommentId: "newer-" + i, authorUid: null, content: "后续页评论" }));
  await upload({ platform: "douyin", comments: more });
  assert.equal((await get("comments?q=" + encodeURIComponent("咨询样本 B")))[0].id, comment.id);
  const newest = await get("comments?workId=" + work.id + "&limit=2");
  const older = await get("comments?workId=" + work.id + "&limit=2&beforeId=" + newest[1].id);
  assert.equal(older.length, 2);
  assert.ok(older.every(row => Number(row.id) < Number(newest[1].id)));
  console.log("PASS archive ingestion, replay, rollback, full-dataset search, customer matching, association and pagination");
  const { verifyArchivePublish } = await import("./qa-archive-publish.mjs");
  await verifyArchivePublish({ pg, api, post, admin });
}

export async function verifyArchiveBrowser({ pg, base, password, api, post, admin, customerId, memberToken }) {
  const commenter = (await pg.query("INSERT INTO customers(customer_no,nickname) SELECT 'qa-browser-commenter',nickname FROM customers WHERE id=$1 RETURNING id", [customerId])).rows[0].id;
  await pg.query("INSERT INTO customer_channel_profiles(customer_id,platform,external_uid) VALUES($1,'douyin','archive-browser-owner'),($2,'douyin','archive-browser-commenter')", [customerId, commenter]);
  const publishUrl = "https://www.douyin.com/video/archive-browser-claim";
  await post("governance/import",admin,{ platform:"douyin",works:[{ externalWorkId:"archive-browser-claim",title:"浏览器验收发布归属",url:publishUrl }],
    comments:[{ externalWorkId:"archive-browser-claim",externalCommentId:"retained",nickname:"访客",content:"已采集的评论" }] });
  const [prior] = await api("works?q=archive-browser-claim",{ token:admin });
  const publisher = await api("me",{ token:memberToken });
  const publish = (await pg.query("INSERT INTO tasks(task_no,title,type,assignee_id,due_at,payload_json) VALUES('qa-browser-publish','浏览器发布回传','PUBLISH',$1,now()+interval '1 day','{}') RETURNING id",[publisher.person_id])).rows[0].id;
  const submit = (expected) => post("tasks/" + publish + "/submissions",memberToken,{ payload:{ work_url:publishUrl } },expected);
  await submit(409);
  const browser = spawn(process.env.QA_PYTHON || "python3", ["scripts/qa-content-governance-ui.py"], {
    stdio: "inherit", env: { ...process.env, QA_WEB_URL: base, QA_CONFIRM_DISPOSABLE: "YES", QA_ADMIN_PASSWORD: password,
      QA_ARCHIVE_CUSTOMER_ID: String(customerId) },
  });
  const [status] = await once(browser, "exit");
  assert.equal(status, 0, "Comment search and targeted reply ticket from the browser");
  assert.equal(Number((await submit()).work_id),Number(prior.id));
  assert.equal((await api("works/" + prior.id + "/comments",{ token:admin }))[0].content,"已采集的评论");
  const [ticket] = (await pg.query("SELECT * FROM tasks WHERE customer_id=$1 AND title='浏览器验收评论回复'", [customerId])).rows;
  assert.ok(ticket.source_comment_id);
  const path = "tasks/" + ticket.id;
  // Submit once, then consume both deterministic receipt pages from the local WeCom provider.
  await post(path + "/customer-delivery/sync", admin, {});
  await post(path + "/customer-delivery/sync", admin, {});
  await post(path + "/customer-delivery/sync", admin, {});
  const delivered = await api(path, { token: admin });
  assert.equal(delivered.customer_delivery.delivery_state, "SENT");
  assert.equal(delivered.status, "PENDING");
  const source = JSON.parse(delivered.payload_json).comment_source;
  assert.equal(source.content, "浏览器验收：请协助跟进本条评论。");
  assert.equal(source.comment_url, "https://example.org/browser-archive-1?comment=browser-comment-1");
  assert.equal(source.platform_comment_id, "browser-comment-1");
  await post(path + "/submissions", memberToken, { payload: { notes: "已收到并记录客户反馈" } });
  await post(path + "/review", admin, { decision: "APPROVE" });
  assert.equal((await api(path, { token: admin })).status, "COMPLETED");
  console.log("PASS browser-originated reply ticket reached mocked WeCom, then separately completed submission and review");
}
