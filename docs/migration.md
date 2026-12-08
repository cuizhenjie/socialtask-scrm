# 迁移到独立 Next.js + 方舟 Supabase

当前业务接口由 `apps/web` 提供，应用不使用数据库连接串。底层仍是 Supabase 托管的 PostgreSQL。

## 1. 数据库与 Storage

- **空工作区**：在同一个方舟 Supabase 工作区的 SQL Editor 依次运行 `supabase/bootstrap.sql`、`supabase/migrations/20261127_next_runtime.sql`、`supabase/migrations/20261128_attachment_uploads.sql`、`supabase/migrations/20261130_atomic_publish_batch.sql`、`supabase/migrations/20261130_wecom_broadcast.sql`、`supabase/migrations/20261201_wecom_bot.sql`、`supabase/migrations/20261202_wecom_bot_worker_status.sql`、`supabase/migrations/20261203_p0_identity_transactions.sql`、`supabase/migrations/20261204_delete_task.sql`、`supabase/migrations/20261204_wecom_directory.sql`、`supabase/migrations/20261204_content_governance.sql`、`supabase/migrations/20261204_wecom_customer_tickets.sql`、`supabase/migrations/20261204_kf_replies.sql`、`supabase/migrations/20261204_wecom_app_settings.sql`、`supabase/migrations/20261204_wecom_inbox_cards.sql`、`supabase/migrations/20261204_wecom_notice_timeline.sql`、`supabase/migrations/20261205_ticket_media_ownership.sql`、`supabase/migrations/20261208_atomic_reminder_tick.sql`、`supabase/storage.sql`。
- 已升级到消息工作台版本的工作区，上线前运行 `supabase/migrations/20261205_ticket_media_ownership.sql`。该脚本替换服务工单事务函数：执行人回传时逐个校验附件归属（他人的附件编号直接拒绝提交），并补写流转记录。脚本可重复执行；不改变函数签名，就绪检查不受影响。此前已被越权挂到工单上的附件链接不会自动清除，需按下文「附件归属排查」核对。
- 已升级到工单删除版本的工作区，按上列顺序执行接下来的四个增量脚本，再升级 Web 和调度器。客户工单依赖通讯录与评论来源表。
- **新建或升级工作区**：完成上述迁移后、切换 Web 镜像前，执行 `supabase/migrations/20261208_atomic_reminder_tick.sql`。迁移可重复执行，仅新增两个调度函数，不改写历史数据。打开 `/api/v1/ready` 确认新应用可用，然后观察定时任务的 `reminders` / `sla` 有无失败及最老待处理事件的积压。回退时恢复上一版 Web 镜像即可，保留新增函数，不回滚已提交的催办记录或已发送通知。滚动切换避免同时运行新旧调度器或手动触发旧版调度。

- 已完成前序迁移的工作区，上线工单删除功能前运行 `supabase/migrations/20261204_delete_task.sql`。应用就绪检查会验证新的数据库函数。
- 企业微信在线配置与消息工作台的升级顺序见下节「旧企微成员和会话」。
- **已有 SocialTask 数据**：先备份并在隔离副本演练；不要重跑 `bootstrap.sql`。已有完整 V1–V11 托管库按上述顺序补齐缺失的增量迁移和 Storage 脚本。如果已部署纯 Next.js 版本，补缺失的附件迁移，并且上线新版前先应用 `20261130_atomic_publish_batch.sql` 与 `20261130_wecom_broadcast.sql`（新版 readiness 会检查函数）；不改变已有附件 ID 和对象键。如果还在旧本地实例，先用受支持的托管库导入/恢复流程迁移业务 schema、表数据和序列，验证记录数与最新 ID，再执行增量；不将数据库密码或连接串交给应用。
- 新增私有桶 `socialtask-attachments`，不要给 `anon` / `authenticated` 加读写策略。浏览器通过经过鉴权的 Next.js 接口获取素材。

### 旧企微成员和会话

从旧版升级时，先停止旧版接收新的企微回调和调度任务，等待在途请求完成，再依次执行以下三项增量迁移。

1. `supabase/migrations/20261204_wecom_app_settings.sql`
2. `supabase/migrations/20261204_wecom_inbox_cards.sql`
3. `supabase/migrations/20261204_wecom_notice_timeline.sql`

启动新版 Web 和调度器，确认 `/api/v1/ready` 就绪后恢复回调和通知，再到「全局设置」保存应用配置。升级后生成的卡片随消息保存并遵循消息保留期，历史消息可从关联工单查看当前信息。

有 CorpID 的部署按企业核对 UserID。升级后，先在「组织通讯录」完成全量同步。历史成员已有关联到同一企业的部门记录时，系统沿用原人员编号。若列表显示「待核验企业」，系统管理员应对照企微管理后台核实企业、人员和 UserID，然后在该行选择「核验企业归属」。这一步保留旧登录账号及工单。如果同步产生的成员已另有登录账号或工单，界面会提示管理员核对冲突。企业快照已移除的成员恢复可见并重新同步后可登录。

新增和 CSV 导入的手工 UserID 使用当时配置的 CorpID。首次企微登录无法认领旧账号，原密码登录继续可用；历史企微登录会话缺少企业来源时，成员需重新进行企微登录。历史应用、机器人会话须有可核验的企业或已归属该企业的人员。企业和人员均未记录的旧会话保留在数据库。独立运行且从未配置 CorpID 的机器人继续使用本地手工绑定及相同机器人编号的历史会话。

## 2. 附件归属排查

`20261205_ticket_media_ownership.sql` 之前，执行人回传时可填入他人的附件编号，提交后该附件即挂到工单上，执行人可凭此下载。应用脚本后，已部署环境按下述查询列出可疑链接并人工核对（转派后前任执行人上传的附件也会列出，属正常情况）。确认属越权挂载的，核对「审计日志」中该任务的 `SUBMIT` 记录与附件下载记录后，再解除对应的 `ticket_material_assets` 链接。

```sql
SELECT m.task_id, m.attachment_id, a.owner_user_id, a.filename, a.created_at AS uploaded_at
FROM ticket_material_assets m
JOIN attachments a ON a.id = m.attachment_id
JOIN tasks t ON t.id = m.task_id
LEFT JOIN users u ON u.id = a.owner_user_id
LEFT JOIN people p ON p.id = u.person_id
WHERE coalesce(u.role, '') NOT IN ('admin', 'manager') AND p.id IS DISTINCT FROM t.assignee_id
ORDER BY m.task_id, m.attachment_id;
```

## 3. 旧附件（如有）

切换前暂停旧系统写入和定时清理，独立备份数据库与旧附件原文件；仅备份元数据不能恢复图片。**不要先删旧上传卷。** 从旧库导出下列查询结果为 JSON 数组；旧文件按 `storage_key` 位于挂载卷的上传目录（或由旧 Next.js 宿主导出其临时目录，若仍可取）。迁移保留原 ID、存储键、任务关联与权限：

```sql
SELECT storage_key,mime,file_size FROM public.attachments WHERE purged_at IS NULL ORDER BY id;
```

```bash
node scripts/migrate-attachments.mjs manifest.json /path/to/read-only-uploads
# 确认目标工作区后再执行；SUPABASE_URL 和 SUPABASE_SERVICE_ROLE_KEY 从秘密管理器注入
node scripts/migrate-attachments.mjs manifest.json /path/to/read-only-uploads --apply
```

默认命令不访问网络。实际迁移不覆盖不同文件，以 SHA-256 回读验证。任何缺件先处理，不把历史文件丢失伪装成迁移成功。备份文件、清单和回读证据仅限授权维护者访问。

## 4. 切换

把 Web 和调度配置一次性指向 Next.js，企微回调 URL 路径不变。旧 Compose 容器不会随新配置自动消失，先按原版本停止旧服务及调度器，再启动新服务；保留旧容器数据卷和升级前备份，不运行 `down -v`。检查 `GET /api/v1/ready`，验证账号密码登录、已有素材下载（核对 SHA-256）、新建工单和回传审核；确认调度器运行后再开真实企微。回退使用已验证的备份、旧附件和切换前版本，先确定切换后新增写入的处理方式。

升级智能机器人版本前，还须先应用 `20261201_wecom_bot.sql`（自建应用会话唯一索引、服务工单事务、桥接队列）。迁移时先停止旧版写入，再升级 Web；旧服务的应用收件箱 upsert 不支持新的分通道索引。回滚整个应用须一起恢复兼容的索引/数据备份；仅停用机器人见 [运行手册](wecom-intelligent-bot.md)。
