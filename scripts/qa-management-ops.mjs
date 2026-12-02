import assert from "node:assert/strict";

// Disposable runtime QA for group/tag batch ticket dispatch and Beijing-time CRM/tag reports.
export async function managementOpsQa({ api, post, admin, workerToken, pg }) {
  const put = (path, body, expected = 200) => api(path, { method: "PUT", token: admin, body, expected });
  const get = (path, expected = 200) => api(path, { token: admin, expected });

  const group = await post("people/groups", admin, { name: "运营派单二组", description: "批量派单与报表测试组" });
  const tag = await post("people/tags", admin, { name: "重点专席标签" });

  const support = await post("people", admin, {
    personNo: "OPS-SUP-01",
    name: "Ops Support",
    personType: "support",
    groupName: group.name,
  });
  const assistant = await post("people", admin, {
    personNo: "OPS-AST-01",
    name: "Ops Assistant",
    personType: "assistant",
    groupName: group.name,
  });
  const creator = await post("people", admin, {
    personNo: "OPS-CRT-01",
    name: "Ops Creator",
    personType: "creator",
    groupName: group.name,
  });

  await put(`people/${support.id}/tags`, { tagIds: [tag.id] });
  await put(`people/${assistant.id}/tags`, { tagIds: [tag.id] });
  await put(`people/${creator.id}/tags`, { tagIds: [tag.id] });

  const assignees = await get("people/assignees");
  const listedSupport = assignees.find((x) => Number(x.id) === Number(support.id));
  assert.ok(listedSupport, "active support appears in assignees");
  assert.ok(String(listedSupport.tag_ids || "").split(",").includes(String(tag.id)), "assignee includes tag_ids");
  assert.ok(String(listedSupport.tag_names || "").includes(tag.name), "assignee includes tag_names");

  const deadline = new Date(Date.now() + 86_400_000).toISOString();
  const batchByFilter = await post("tickets/batch", admin, {
    groupId: group.id,
    tagId: tag.id,
    title: "分组标签批量巡检",
    description: "按分组与标签一键下发客服和助理工单",
    priority: "HIGH",
    deadline,
  });
  assert.equal(batchByFilter.created_count, 2, "group+tag batch dispatches only to support & assistant");
  assert.equal(batchByFilter.task_ids.length, 2);
  assert.ok(batchByFilter.batch_key);

  const audits = await pg.query(
    "SELECT entity,entity_id,action,after_json FROM audit_logs WHERE entity='ticket_batch' AND entity_id=$1",
    [batchByFilter.batch_key],
  );
  assert.equal(audits.rows.length, 1, "ticket_batch audit row written");
  assert.equal(audits.rows[0].action, "BATCH_CREATE");

  const tpl = await post("ticket-templates", admin, {
    key: "ops_batch_tpl",
    title: "批量巡检模板",
    expectedVersion: 0,
    fields: [{ key: "scope", label: "巡检范围", phase: "DISPATCH", kind: "TEXT", required: true }],
  });
  const batchByIds = await post("tickets/batch", admin, {
    assigneeIds: [support.id, support.id],
    title: "模板批量工单",
    description: "带模板字段的批量派单",
    priority: "NORMAL",
    deadline,
    templateKey: tpl.key,
    templateVersion: tpl.version,
    fieldValues: { scope: "华东客服席位" },
  });
  assert.equal(batchByIds.created_count, 1, "duplicate assigneeIds are deduplicated cleanly");

  await post("tickets/batch", workerToken, { assigneeIds: [support.id], title: "越权", description: "测试", deadline }, 403);
  await post("tickets/batch", admin, { title: "缺少目标", description: "测试", deadline }, 400);
  await post("tickets/batch", admin, { assigneeIds: [support.id], sourceMessageId: 1, title: "来源", description: "测试", deadline }, 400);
  await post("tickets/batch", admin, { assigneeIds: [creator.id], title: "非客服", description: "测试", deadline }, 409);
  await post("tickets/batch", admin, { tagId: 999999, title: "坏标签", description: "测试", deadline }, 400);
  console.log("PASS management Batch Tickets: assignees tags, group+tag filter, template snapshot, rejections");

  const fullReport = await get("reports/tickets");
  assert.equal(fullReport.filters.time_basis, "created_at Asia/Shanghai");
  const tagRow = (fullReport.by_tag || []).find((r) => Number(r.tag_id) === Number(tag.id));
  assert.ok(tagRow && Number(tagRow.total) >= 3, "report includes by_tag totals");
  assert.ok(fullReport.crm_funnel && typeof fullReport.crm_funnel.batches === "number");
  assert.ok(Array.isArray(fullReport.crm_funnel.by_customer_segment));

  const boundaryTaskId = batchByFilter.task_ids[0];
  await pg.query("UPDATE tasks SET created_at=$1 WHERE id=$2", ["2025-05-01T17:00:00Z", boundaryTaskId]);
  try {
    const shanghaiIncluded = await get(`reports/tickets?from=2025-05-02&to=2025-05-02&tagId=${tag.id}`);
    assert.equal(Number(shanghaiIncluded.summary.total), 1, "2025-05-01T17:00Z falls in 2025-05-02 Asia/Shanghai");
    assert.equal(shanghaiIncluded.daily[0]?.day, "2025-05-02", "daily bucket uses Asia/Shanghai date");
    const shanghaiExcluded = await get(`reports/tickets?from=2025-05-01&to=2025-05-01&tagId=${tag.id}`);
    assert.equal(Number(shanghaiExcluded.summary.total), 0, "2025-05-01 Asia/Shanghai excludes 17:00Z");
  } finally {
    await pg.query("UPDATE tasks SET created_at=now() WHERE id=$1", [boundaryTaskId]);
  }
  console.log("PASS management Reports: Asia/Shanghai boundaries, by_tag breakdown, crm_funnel");
}
