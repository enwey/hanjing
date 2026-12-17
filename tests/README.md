# 测试记录

- 2026-12-17 推广医生与小程序推广员解耦逻辑专项修复（[routes/admin.js](../hanjing-clinic-backend/routes/admin.js#L2860) 患者详情改 `LEFT JOIN users` 修复无微信账号患者报 404；[temporary-runtime-cleanup/index.js](../hanjing-clinic-backend/temporary-runtime-cleanup/index.js#L35-L141) 清理 `promoters` 时同步清空 `users.bound_promoter_id`；[product-validation.js](../hanjing-clinic-backend/product-validation.js#L14) 改为校验 `max(backend_rate_x, backend_rate_y) + commission_rate_level1 + commission_rate_level2 <= 100`；[routes/client.js](../hanjing-clinic-backend/routes/client.js#L7762-L7771) 与 [backend-referrals.js](../hanjing-clinic-backend/backend-referrals.js#L111-L138) 使已停用医生不再拦截小程序邀请码且允许新活跃医生覆盖 `bound_promoter_id`；[distribution-read-scope.js](../hanjing-clinic-backend/distribution-read-scope.js#L12-L17) `promoterReadScope` 补齐 `users.bound_promoter_id` 门店可见范围；[routes/client.js](../hanjing-clinic-backend/routes/client.js#L850-L859) 双微信合号迁移 `bound_promoter_id`），状态为待回归。开发自测：6 项修改文件 `node --check` 通过、隔离真实 MySQL 专项复测 6/6 全通过、全链路解耦 E2E 14/14 通过、[distribution.integration.test.js](../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过；[backend-promoters.integration.test.js](../hanjing-clinic-backend/tests/backend-promoters.integration.test.js) 尚含旧耦合逻辑断言待同步，真机与管理后台界面待独立回归。[报告](mini-program/decoupled-doctor-referral-2026-12-17.md)

- 2026-12-17 医生/后台推广员佣金范围限定（[backend-referrals.js](../hanjing-clinic-backend/backend-referrals.js#L98-L155) 限定 `source_type = 'backend'` 推广员仅在携带 `appointment_id` 的预约开单且商品开启 `backend_referral_enabled` 时按 `X%/Y%` 计佣；小程序商城直接下单及仅开启小程序分销 `is_distribution` 的商品不给后台推广员计发佣金，小程序推广员原有分销不受影响），状态为待回归。开发自测：`node --check` 通过、隔离真实 MySQL 10 步全链路（含商城下单 0 佣金与仅小程序分销商品 0 佣金）10/10 通过、[distribution.integration.test.js](../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过；真机与线上待独立回归。

- 2026-12-17 患者详情绑定后台推广员与预约成单佣金全链路修复（[patient/detail.vue](../hanjing-clinic-管理后台源码-20260607/src/views/patient/detail.vue#L784-L993) 放开后台推广员展示并开启 `<t-select filterable>` 姓名/手机号搜索；[routes/admin.js](../hanjing-clinic-backend/routes/admin.js#L7665-L7758) `bind-promoter` 与 [distribution-relationships.js](../hanjing-clinic-backend/distribution-relationships.js#L3-L13) 支持写入 `parent_distributor_id` 并保持互斥约束；[backend-referrals.js](../hanjing-clinic-backend/backend-referrals.js#L19-L101)、[routes/client.js](../hanjing-clinic-backend/routes/client.js#L5094-L5098) 与 [routes/admin.js](../hanjing-clinic-backend/routes/admin.js#L1980-L1983) 为已绑定后台推广员患者自动关联预约 `referral_promoter_id`、修复新绑首单误算老客 `Y%`；[routes/backend-promoter.js](../hanjing-clinic-backend/routes/backend-promoter.js#L35-L55) 统一推广后台佣金与对账口径），状态为待回归。开发自测：隔离真实 MySQL 全链路闭环 8/8 通过（绑定->小程序预约->首单 20% `referral_new`->复购 8% `referral_existing`->推广后台数据一致）、[distribution.integration.test.js](../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过、管理后台 `vue-tsc --noEmit && vite build` 通过、本地 `dev:all` 已重启；管理后台登录后界面与真机小程序端待独立回归。

- 2026-12-17 首页推荐医生配置（方案 A）严格测试及 2 处 Bug 修复（[routes/client.js](../hanjing-clinic-backend/routes/client.js#L8374-L8392) `/api/v1/home/stats` 补齐返回全院 `reviewCount` 与 [pages/index/index.js](../mp-weixin-rewrite/pages/index/index.js#L159-L167) 优先按全院评价数判断满意率门槛，避免仅推荐医生评价数不足时误回退 `98%`；[routes/admin.js](../hanjing-clinic-backend/routes/admin.js#L1240) `/api/admin/${context}/options/doctors` 补齐返回 `d.is_recommended`；并重启本地 `dev:all` 后端解决旧进程未加载新代码导致的保存状态不变问题），状态为待回归。开发自测：隔离真实 MySQL 14/14 全通过、小程序 `loadPage` 满意率恢复显示 `90%`、`routes/admin.js`/`routes/client.js`/`pages/index/index.js` `node --check` 通过，浏览器访问 `http://localhost:3000/doctor` 实测关闭「首页推荐展示」并保存（HTTP 200）、刷新持久化及恢复均正常；真机小程序端待独立回归。[报告](mini-program/doctor-recommended-2026-12-17.md)

- 2026-12-04 全端（运营后台、推广后台、PC 患者端、小程序端及后端）手机号显示与搜索全面排查修复（[routes/admin.js](../hanjing-clinic-backend/routes/admin.js) 抽取 `buildPatientPhoneSearchClause` 支持 11 位加密精确、3～10 位部分号段及空格/横杠号段搜索，覆盖患者/创建订单选患者/预约/全局搜索，并修复推广员下级、患者详情推荐人、患者订单、订单列表/退款/详情、内容列表、IM 会话列表未解密脱敏问题；运营后台 [OrderCreateDialog.vue](../hanjing-clinic-管理后台源码-20260607/src/components/OrderCreateDialog.vue) 增加 `:filter="() => true"`、[patient/index.vue](../hanjing-clinic-管理后台源码-20260607/src/views/patient/index.vue) 接入后端 `search`；推广后台 [routes/backend-promoter.js](../hanjing-clinic-backend/routes/backend-promoter.js) 与 [promoters/index.vue](../hanjing-promoter-portal/src/views/promoters/index.vue) 接入团队成员手机号搜索），状态为待回归。开发自测：隔离真实 MySQL 7 组全链路手机号搜索与脱敏展示验证通过，管理后台 `vue-tsc --noEmit && vite build` 与推广后台 `vite build` 通过；各端页面交互及线上回归待验证。[记录](mini-program/review-readiness-2026-11-27.md#2026-12-04-全端手机号显示与搜索排查修复)

- 2026-12-04 延迟小程序推广员建档时机至进入邀请页或保存海报/分享触发，并修复管理后台推广明细佣金比例显示 0% 问题（[routes/client.js](../hanjing-clinic-backend/routes/client.js) `GET /api/v1/distribution/info`、`/commission-stats` 只读不提前建档，`GET /api/v1/distribution/invite-info` 与 `POST /api/v1/distribution/open` 按需建档以立即显示邀请码与小程序码；[routes/admin.js](../hanjing-clinic-backend/routes/admin.js) `/api/admin/distribution/promoters/:id/commissions` 补齐 `commission_rate` 解析/计算），状态为待回归。开发自测：`admin.js`/`client.js`/`invite/index.js` `node --check` 通过，[review-readiness-2026-11-27.test.mjs](mini-program/review-readiness-2026-11-27.test.mjs) 5/5 与隔离 MySQL [distribution.integration.test.js](../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过；真机按需建档与后台明细比例展示待端到端回归。[记录](mini-program/review-readiness-2026-11-27.md#2026-12-04-延迟推广员建档与修复推广明细比例显示)

- 2026-12-04 升级后台运行数据清理工具（[temporary-runtime-cleanup/index.js](../hanjing-clinic-backend/temporary-runtime-cleanup/index.js)）：清理「患者管理」时不再保留 `users`，改为整条删除 `users` 及全部关联绑定、提现授权/银行卡、微信转账流水、支付防重流水、日志与通知队列表；清理「预约管理」同步清理 `appointment_number_sequences`，状态为待回归。开发自测：隔离真实 MySQL [temporary-runtime-cleanup.integration.mjs](admin/temporary-runtime-cleanup.integration.mjs) 验证 `patients`/`users`/`user_oauth_bindings`/`mini_program_logs`/`orders`/`order_wechat_payment_claims` 均整条清空至 0；真机重登新号流程与线上环境待回归。[记录](mini-program/review-readiness-2026-11-27.md#2026-12-04-升级运行数据清理为整条彻底删除)

- 2026-12-04 修复双微信授权不同手机号仍进入同一账号缺陷（[routes/client.js](../hanjing-clinic-backend/routes/client.js) `wx-login` 与 [oauth-bindings.js](../hanjing-clinic-backend/oauth-bindings.js) 在命中的 `user` 已有其他已验证手机号时改为仅解绑并迁移当前 `openid` 到目标/新建手机号账号，不再覆盖原账号手机号或误合并原账号），并排查补齐运行数据清理工具 [temporary-runtime-cleanup/index.js](../hanjing-clinic-backend/temporary-runtime-cleanup/index.js) 遗漏的 `wechat_withdraw_transfers`（此前外键关联会阻断清理）、`order_wechat_payment_claims` 以及清理患者时同步清空保留账号的 `avatar_url`/`gender`/`birthday`（避免重登恢复旧头像），状态为待回归。开发自测：隔离 MySQL 双微信双手机号分号/迁号专项通过，[temporary-runtime-cleanup.integration.mjs](admin/temporary-runtime-cleanup.integration.mjs) 通过，[review-readiness-2026-11-27.test.mjs](mini-program/review-readiness-2026-11-27.test.mjs) 5/5 通过；真机双微信授权登录及线上环境运行数据清理待回归。[记录](mini-program/review-readiness-2026-11-27.md#2026-12-04-修复双微信不同手机号登录串号及运行数据清理遗漏表)

- 2026-12-04 恢复小程序分销中心「邀请好友」入口、邀请页与后端邀请接口（[center/index.js](../mp-weixin-rewrite/pages/distribution/center/index.js) 恢复入口、[invite/index.js](../mp-weixin-rewrite/pages/distribution/invite/index.js) 与 [invite/index.wxml](../mp-weixin-rewrite/pages/distribution/invite/index.wxml) 从 `25b9ec1` 恢复保留隐私弹窗、[team/index.js](../mp-weixin-rewrite/pages/distribution/team/index.js)/[team/index.wxml](../mp-weixin-rewrite/pages/distribution/team/index.wxml) 恢复一/二级成员统计，以及 [routes/client.js](../hanjing-clinic-backend/routes/client.js) 恢复 `GET /api/v1/distribution/invite-info`、推广码/二维码与两级规则说明），状态为待回归。开发自测：4 个改动文件 `node --check` 语法通过，[review-readiness-2026-11-27.test.mjs](mini-program/review-readiness-2026-11-27.test.mjs) 5/5 与隔离 MySQL [distribution.integration.test.js](../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过；真机邀请页海报保存、微信转发绑定及小程序端跳转待真机回归。[记录](mini-program/review-readiness-2026-11-27.md#2026-12-04-恢复小程序邀请好友入口及后端邀请接口)

- 2026-12-04 恢复二级推广分佣（`backend-referrals.js` 二级计佣与防重复/防自购、[client.js](../hanjing-clinic-backend/routes/client.js) `GET /api/v1/distribution/products` 返回 `commissionRateLevel2`、管理后台 [edit.vue](../hanjing-clinic-管理后台源码-20260607/src/views/distribution/edit.vue) 恢复二级佣金比例配置，以及 [review-readiness-2026-11-27.test.mjs](mini-program/review-readiness-2026-11-27.test.mjs) 断言同步），状态为待回归。开发自测：9 组二级分佣全场景矩阵（含标准 A->B->C 二级、幂等防重、单级/无上级、禁用一级仍发二级、优惠券按实付比例分摊与混合购物车、后台推广员新/老客 X%/Y% 与一级不重复、商品费率合计 ≤100% 校验、奇数分摊余数逐分归属、自购/同人防重复、以及 `refunds.js` `settleRefund` 待结算与已结算二级佣金退款回扣）9/9 通过；[review-readiness-2026-11-27.test.mjs](mini-program/review-readiness-2026-11-27.test.mjs) 5/5、[backend-referral-mini.test.js](../hanjing-clinic-backend/tests/backend-referral-mini.test.js) 1/1、隔离 MySQL 真实库集成 [distribution.integration.test.js](../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 及管理后台 `vue-tsc --noEmit && vite build` 均通过（说明：既有旧 VM 脚本 [two-level-commission.cjs](backend-api/two-level-commission.cjs) 与 [two-level-commission-regression.cjs](backend-api/two-level-commission-regression.cjs) 因直接抽取已重构的旧内联实现而未通过，未计为通过；真机支付到账及后台下单端到端验收待部署后执行）。[记录](mini-program/review-readiness-2026-11-27.md#2026-12-04-恢复二级推广分佣及全场景验证)

- 2026-11-29 修复小程序社区「专家」Tab（tabBar 主页面 [pages/appointment/index.js](../mp-weixin-rewrite/pages/appointment/index.js) 漏同步 `hasRelatedDoctor` / `isOfficial` 及官方 `'专家'` 分类统一筛选），[community-expert-doctor-2026-11-25.test.cjs](mini-program/community-expert-doctor-2026-11-25.test.cjs)、[community-content-security-2026-11-27.test.mjs](mini-program/community-content-security-2026-11-27.test.mjs) 17/17 与游客社区回归 3/3 通过，状态为待回归；并生成 4 份微信审核申诉证明截图置于 `备案材料/审核申诉证明材料/`。[记录](mini-program/review-readiness-2026-11-27.md#2026-11-29-提审驳回（医生详情强制登录与登录返回循环）及全量游客链路排查修复)

- 2026-11-29 修复小程序提审合规/游客链路/低级渲染与事件缺陷，补齐患者头像兜底展示，并将同手机号多微信登录改造为行业 `user_oauth_bindings` 一主多绑与多 `openid` 全模块适配（深度复测修复 `routes/client.js` 漏导入 `ensureUserWechatBindingRow`、`oauth-bindings.js`/`db.js` 过滤 `local_devtools_dedicated_user_v1` 及 `queryOne` 兼容 `conn.execute`，并补齐合号迁移 `wechat_withdraw_transfers`/`user_membership_history`、`snore_assessments` 重复键保护与 `change-phone` 明文手机冲突拦截），状态为待回归（审核第 3 条 AI 标识问题按要求暂未改动）。开发自测行为模拟 6/6 组、81 张表 DDL 校验、73 个后端文件跨模块导入导出一致性、小程序 59 页 WXML 绑定校验、游客/头像/多微信专项全通过、[community-content-security-2026-11-27.test.mjs](mini-program/community-content-security-2026-11-27.test.mjs) 17/17、[review-defects-2026-11-27.test.mjs](mini-program/review-defects-2026-11-27.test.mjs) 12/12、[review-readiness-2026-11-27.test.mjs](mini-program/review-readiness-2026-11-27.test.mjs) 5/5、[wechat-notification-config.test.js](../hanjing-clinic-backend/tests/wechat-notification-config.test.js) 7/7、[wechat-v2.test.js](../hanjing-clinic-backend/tests/wechat-v2.test.js) 3/3、[backend-referral-mini.test.js](../hanjing-clinic-backend/tests/backend-referral-mini.test.js) 1/1、[schema-sync.test.js](../hanjing-clinic-backend/tests/schema-sync.test.js) 8/8、既有登录/预约/社区套件及管理后台 `vue-tsc --noEmit && vite build` 均通过（Mock 隔离）；微信开发者工具 CLI 与真实 MySQL 集成尚未执行回归。[记录](mini-program/review-readiness-2026-11-27.md#2026-11-29-提审驳回（医生详情强制登录与登录返回循环）及全量游客链路排查修复)

- 2026-11-27 管理后台新增文章评论查看、编辑、软删除与删除原因查看，状态为待回归。开发自测管理端 `vue-tsc --noEmit && vite build` 通过，`article-comments-2026-11-27.test.mjs` 2/2 通过（Mock 权限与数据库事务）；未部署重启或连接真实 MySQL 验证。[管理端记录](admin/README.md)

- 2026-11-27 小程序提审合规与社区安全全项修复及软删除占位优化完成，状态为待回归。覆盖个人资料昵称内容安全检测、评论举报、帖子与评论软删除占位/个人记录保留、隐私弹窗全页面挂载与隐私政策/注销入口对齐、暂不打包 `pages/live`（保留源码）、分销文案一致化与开关控制、评估结果页免责提示及选店按需定位。开发自测 `community-content-security` 14/14、`community-composer` 9/9、`community-my-activity` 4/4（均为替身验证）、WXML 标签检查及 JS 语法通过；待部署后端并在真机及微信公众平台后台完成提审前核验。[记录](mini-program/community-content-security-2026-11-27.md)

- 2026-11-19 提现页和分销首页余额覆盖独立回归 10/10，60 元超额申请未发送。[记录](mini-program/distribution-center-2026-11-19.md#余额覆盖独立回归)

- 2026-11-19 [商城完整测试第十三轮](mini-program/mall-full-audit-round13-2026-11-19.md)，两项独立回归通过，商城模块 186/186。

- 2026-11-19 提现页和分销首页余额覆盖已修复，开发自测 10/10，待回归。[记录](mini-program/distribution-center-2026-11-19.md#余额覆盖修复)

- 2026-11-19 分销中心复测 93/95：旧五项失败已区分环境和替身原因，新增两处余额覆盖。[报告](mini-program/distribution-center-2026-11-19.md)

- 2026-11-19 [商城完整测试第十二轮](mini-program/mall-full-audit-round12-2026-11-19.md)，三项独立回归通过，商城模块 183/183。

- 2026-11-19 分销中心三页独立回归 8/8，旧成功和旧错误均不影响最新状态。[记录](mini-program/distribution-center-2026-11-19.md#独立回归)

- 2026-11-19 分销中心三页旧响应覆盖已修复，开发自测 5/5，待回归。[记录](mini-program/distribution-center-2026-11-19.md#修复记录)

- 2026-11-19 分销中心测试：页面 2/5，复现三页旧响应覆盖；推广隔离 MySQL 脚本通过。[报告](mini-program/distribution-center-2026-11-19.md)

- 2026-11-19 [商城完整测试第十一轮](mini-program/mall-full-audit-round11-2026-11-19.md)，两项独立回归通过，商城模块 180/180。

- 2026-11-19 小程序预约第十九轮全流程复测 201/201，未发现新问题。[报告](mini-program/appointment-flow-round19-2026-11-19.md)

- 2026-11-19 [商城完整测试第十轮](mini-program/mall-full-audit-round10-2026-11-19.md)，三项独立模块回归通过，专项 4/4。

- 2026-11-19 小程序预约第十八轮：197/197，旧版付款隔离 MySQL 5/5，未发现新问题。[报告](mini-program/appointment-flow-round18-2026-11-19.md)

- 2026-11-19 小程序预约 R17-01 隔离 MySQL 独立回归 4/4 通过。[回归记录](mini-program/appointment-flow-round17-2026-11-19.md#独立回归)

- 2026-11-19 [商城完整测试第九轮](mini-program/mall-full-audit-round9-2026-11-19.md)，三项独立回归通过，商城模块 172/172。

- 2026-11-19 小程序预约 R17-01 已修复，隔离 MySQL 开发自测 4/4，待回归。[修复记录](mini-program/appointment-flow-round17-2026-11-19.md#修复记录)

- 2026-11-19 小程序预约第十七轮：195/196，隔离 MySQL 复现并发确认误报 409，待决定修复。[报告](mini-program/appointment-flow-round17-2026-11-19.md)

- 2026-11-19 小程序预约第十六轮：既有 192/192，隔离 MySQL 并发 3/3，未发现新业务缺陷。[报告](mini-program/appointment-flow-round16-2026-11-19.md)

- 2026-11-19 [商城完整测试第八轮](mini-program/mall-full-audit-round8-2026-11-19.md)，三项独立回归通过，商城模块 169/169。

- 2026-11-19 小程序预约跨实例支付防重专项回归 7/7，隔离 MySQL 并发占用结果符合预期。[回归记录](mini-program/appointment-flow-round15-2026-11-19.md#独立回归)

- 2026-11-19 小程序预约跨实例支付防重已修复，开发自测 49/49，待回归。[修复记录](mini-program/appointment-flow-round15-2026-11-19.md#修复记录)

- 2026-11-19 [商城完整测试第七轮](mini-program/mall-full-audit-round7-2026-11-19.md)，两项独立回归通过，商城模块 165/165。

- 2026-11-19 小程序预约第十五轮：188 项，187 通过、1 失败，待决定修复。[报告](mini-program/appointment-flow-round15-2026-11-19.md)

- 2026-11-19 [小程序治疗模块非真机测试](mini-program/treatment-2026-11-19.md)，TRT-01～TRT-06 独立回归通过，页面 30/30，隔离 MySQL 集成 17/19，TRT-07、TRT-08 独立回归通过；已绑定设备全模块复测 39/44，治疗人切换及异常复测 52/61，页面 30/30，TRT-11～TRT-13 独立回归通过，隔离 MySQL 65/65。

- 2026-11-19 小程序预约第十四轮三项修复独立回归通过，185/185；真机、跨实例并发及实际扣款未验证。[回归记录](mini-program/appointment-flow-round14-2026-11-19.md#独立回归)

- 2026-11-19 小程序预约第十四轮三项问题已修复，开发自测 45/45，待回归。[修复记录](mini-program/appointment-flow-round14-2026-11-19.md#修复记录)

- 2026-11-19 [小程序商城完整测试第六轮](mini-program/mall-full-audit-round6-2026-11-19.md)，三项独立回归通过，模块 161/161，隔离 MySQL 建单专项通过。

- 2026-11-19 [后台推广流程本地启动后全链路复测](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-本地启动后全链路复测)，隔离 MySQL 31/31、扫码 30/30，已测场景无新缺陷。

- 2026-11-19 小程序预约第十四轮：183 项，180 通过、3 失败，待决定修复。[报告](mini-program/appointment-flow-round14-2026-11-19.md)

- 2026-11-19 [FLOW-29 独立回归](mini-program/backend-promoter-flow-2026-11-18.md#flow-29-独立回归)，隔离 MySQL 31/31、支付模块 10/10，回归通过。

- 2026-11-19 [FLOW-29 微信流水跨订单防重修复](mini-program/backend-promoter-flow-2026-11-18.md#flow-29-修复记录)，隔离 MySQL 开发自测 31/31，支付模块 10/10，待独立回归。

- 2026-11-19 小程序预约第十三轮两项修复独立回归通过，177/177；真实支付及数据库落库未验证。[回归记录](mini-program/appointment-flow-round13-2026-11-19.md#独立回归)

- 2026-11-19 [商城第五轮剩余四项修复](mini-program/mall-full-audit-round5-2026-11-19.md)，独立回归通过，商城模块 157/157，隔离 MySQL 验证并发重试仅建单和扣库存一次。

- 2026-11-19 小程序预约第十三轮两类问题已修复，开发自测 34/34，待回归。[修复记录](mini-program/appointment-flow-round13-2026-11-19.md#修复记录)

- 2026-11-19 [推广全链路再次集成排查](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-推广全链路再次集成排查)，集成 29/30、扫码 30/30，新增 FLOW-29，待决定修复。

- 2026-11-19 小程序预约第十三轮：173 项，169 通过、4 失败，归为 2 类问题，待决定修复。[报告](mini-program/appointment-flow-round13-2026-11-19.md)

- 2026-11-19 小程序预约第十二轮四项修复独立回归通过，164/164；真实支付及数据库落库未验证。[回归记录](mini-program/appointment-flow-round12-2026-11-19.md#独立回归)

- 2026-11-19 [后台推广流程隔离 MySQL 异常补测](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-隔离-mysql-异常补测)，新增 4/4、集成合计 24/24，通过预约号源、库存、预支付重试和现金订单回滚检查。

- 2026-11-19 小程序预约第十二轮四类问题已修复，开发自测 40/40，待回归。[修复记录](mini-program/appointment-flow-round12-2026-11-19.md#修复记录)

- 2026-11-19 [发货通知和就诊提醒独立回归](mini-program/wechat-post-success-subscribe-2026-11-19.md#发货通知和就诊提醒独立回归)：客户端模块专项 12/12，既有流程和数据完整性 77/77 通过。微信真机未验证。

- 2026-11-19 [后台推广码全链路隔离 MySQL 回归](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-恢复-mysql-后全链路集成回归)，集成 22/22、扫码模块 30/30，FLOW-21 与 FLOW-18 落库回归通过。

- 2026-11-19 小程序预约第十二轮：152 项，143 通过、9 失败，归为 4 类问题，待决定修复。[报告](mini-program/appointment-flow-round12-2026-11-19.md)

- 2026-11-19 [推广资格订阅独立回归](mini-program/wechat-post-success-subscribe-2026-11-19.md#推广资格订阅独立回归)：客户端模块 7/7，通过；微信真机未验证。

- 2026-11-19 [推广资格订阅时点调整](mini-program/wechat-post-success-subscribe-2026-11-19.md#推广资格订阅入口调整)：保存海报成功后或用户确认已分享后可订阅，专项自测通过，待独立回归。

- 2026-11-19 [FLOW-21 PNG 解压独立回归](mini-program/backend-promoter-flow-2026-11-18.md#flow-21-png-解压独立回归)，模块 11/11 通过，隔离 MySQL 集成验证受阻。

- 2026-11-19 小程序预约第十一轮五类修复独立回归通过，139/139；微信真机及实际扣款未验证。[回归记录](mini-program/appointment-flow-round11-2026-11-19.md#独立回归)

- 2026-11-19 小程序预约第十一轮五类问题已修复，开发自测 61/61，待回归。[修复记录](mini-program/appointment-flow-round11-2026-11-19.md#修复记录)

- 2026-11-19 [小程序业务完成后订阅](mini-program/wechat-post-success-subscribe-2026-11-19.md)：商城、预约、提现及推广入口调整完成，开发自测通过，待独立回归。

- 2026-11-19 [FLOW-21 PNG 解压校验修复](mini-program/backend-promoter-flow-2026-11-18.md#flow-21-png-解压校验修复)，非真机开发自测 19/19，待独立回归。

- 2026-11-19 小程序预约第十一轮：137 项，131 通过、6 失败，归为 5 类问题，待决定修复。[报告](mini-program/appointment-flow-round11-2026-11-19.md)

- 2026-11-19 [后台推广码两项独立回归](mini-program/backend-promoter-flow-2026-11-18.md#flow-21-与-flow-18-独立回归)，模块 12/14。FLOW-18 通过，FLOW-21 不通过；隔离集成验证受阻。

- 2026-11-19 [后台推广码 FLOW-21 与 FLOW-18 修复](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-flow-21-与-flow-18-修复记录)，非真机开发自测 47/47，待回归。

- 2026-11-19 小程序预约第十轮四类修复独立回归通过，129/129；微信真机和实际扣款未验证。[回归记录](mini-program/appointment-flow-round10-2026-11-19.md#独立回归)

- 2026-11-19 [后台推广码全链路再次逐项排查](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-全链路再次逐项排查)，非真机模块 83/86，新增 FLOW-21，复现 FLOW-18，隔离接口验证受阻。

- 2026-11-19 [小程序商城完整复测第五轮](mini-program/mall-full-audit-round5-2026-11-19.md)：154 项中 148 项通过、6 项失败，归为 5 类问题，待决定修复。微信真机未验证。

- 2026-11-19 小程序预约第十轮四类问题已修复，开发自测 42/42，待回归。[修复记录](mini-program/appointment-flow-round10-2026-11-19.md#修复记录)

- 2026-11-19 [小程序商城补付超时独立回归](mini-program/mall-full-audit-2026-11-19.md#独立回归)：客户端模块回归通过，独立用例 7/7、相关脚本 60/60，微信真机未验证。

- 2026-11-19 [后台推广码全流程异常补测](mini-program/backend-promoter-flow-2026-11-18.md#2026-11-19-非真机阻断与异常补测)，模块 50/51，复现 FLOW-18；隔离数据库集成验证受阻。

- 2026-11-19 [小程序商城补付超时修复](mini-program/mall-full-audit-2026-11-19.md#修复记录)：核对返回 401、403 或 404 时清除旧订单，核对超时时保留订单。开发自测 46/46，待独立回归。

- 2026-11-19 小程序预约第十轮：127 项，121 通过、6 失败，归为 4 类问题，待决定修复。[报告](mini-program/appointment-flow-round10-2026-11-19.md)

- 2026-11-19 [小程序商城完整复测第四轮](mini-program/mall-full-audit-2026-11-19.md)：145 项中 143 项通过，2 项失败归为 1 类缺陷。补付超时后核对返回 403 或 404 仍显示旧订单，待决定修复。微信真机未验证。

- 2026-11-19 小程序预约第九轮四类修复独立回归通过，119/119；微信真机、真实写库及支付未验证。[回归记录](mini-program/appointment-flow-round9-2026-11-18.md#独立回归)

- 2026-11-18 小程序预约第九轮四类问题已修复，119 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round9-2026-11-18.md#修复记录)

- 2026-11-18 小程序预约第九轮逐项测试 119 项，115 通过、4 失败，归为 4 类，待决定修复。[报告](mini-program/appointment-flow-round9-2026-11-18.md)

- 2026-11-18 小程序预约第八轮五类修复独立回归 112 项全部通过，后端取消实际写库未验证。[回归记录](mini-program/appointment-flow-round8-2026-11-18.md#独立回归)

- 2026-11-18 小程序预约第八轮五类问题已修复，112 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round8-2026-11-18.md#修复记录)

- 2026-11-18 小程序预约第八轮检查 112 项，106 通过、6 失败，归为 5 类问题，待决定修复。[报告](mini-program/appointment-flow-round8-2026-11-18.md)

- 2026-11-18 [小程序商城完整复测第三轮](mini-program/mall-state-audit-2026-11-18.md)：价格变化、状态冲突和订单 404 已独立回归通过，专项 6/6、其余商城检查 115/115；真实微信未验证。

- 2026-11-18 小程序预约第七轮四类修复在客户端模块范围回归通过，107 项全部通过。[回归记录](mini-program/appointment-flow-round7-2026-11-18.md#独立回归)

- 2026-11-18 小程序预约第七轮四类问题已修复，104 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round7-2026-11-18.md#修复记录)

- 2026-11-18 小程序预约第七轮逐项测试 104 项，99 通过、5 失败，归为 4 类问题，待决定修复。[报告](mini-program/appointment-flow-round7-2026-11-18.md)

- 2026-11-18 小程序预约第六轮五类修复在客户端模块范围回归通过，96 项全部通过。[回归记录](mini-program/appointment-flow-round6-2026-11-18.md#独立回归)

- 2026-11-18 小程序预约第六轮五类问题已修复，96 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round6-2026-11-18.md#修复记录)

- 2026-11-18 [扫码后邀请码处理专项](mini-program/invite-scan-audit-2026-11-18.md) 第二轮非真机独立回归 30/30，三类问题均在客户端模块范围通过。保留上轮 23/26 证据。

- 2026-11-18 小程序预约第六轮逐项测试 96 项，90 通过、6 失败，归为 5 类问题，待决定修复。[报告](mini-program/appointment-flow-round6-2026-11-18.md)

- 2026-11-18 小程序预约第五轮四类修复在客户端模块范围回归通过，86 项全部通过。[回归记录](mini-program/appointment-flow-round5-2026-11-18.md#独立回归)

- 2026-11-18 小程序预约第五轮四类问题已修复，86 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round5-2026-11-18.md#修复记录)

- 2026-11-18 [后台推广码、绑定与订单佣金专项](mini-program/backend-promoter-flow-2026-11-18.md) 非真机逐项排查，客户端 30/30、隔离接口 19/20；大额混合订单推荐佣金少 1 分，FLOW-18 待修复。

- 2026-11-18 [小程序商城完整复测第二轮](mini-program/mall-boundary-audit-2026-11-18.md)：下架商品及物流阻塞独立回归通过，专项 5/5、边界 14/14；真机和真实物流未验证。

- 2026-11-18 小程序预约第五轮测试 85 项，79 通过、6 失败，归为 4 类问题；本机只读 HTTP 检查 4 项符合预期。[报告](mini-program/appointment-flow-round5-2026-11-18.md)

- 2026-11-18 小程序预约第四轮四类修复在客户端模块范围回归通过，76 项全部通过。[回归记录](mini-program/appointment-flow-round4-2026-11-18.md#独立回归)

- 2026-11-18 小程序预约第四轮四类问题已修复，76 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round4-2026-11-18.md#修复记录)

- 2026-11-18 小程序预约第四轮逐项测试 74 项，69 通过、5 失败，归为 4 类问题，待决定修复。[报告](mini-program/appointment-flow-round4-2026-11-18.md)

- 2026-11-18 医生详情及预约评价四类修复在客户端模块范围回归通过，66 项全部通过。[回归记录](mini-program/appointment-flow-round3-2026-11-18.md#独立回归)

- 2026-11-18 医生详情及预约评价四类问题已修复，66 项开发自测通过，待回归。[修复记录](mini-program/appointment-flow-round3-2026-11-18.md#修复记录)

- 2026-11-18 小程序预约第三轮逐项测试 65 项，59 通过、6 失败，归为医生详情及评价 4 类问题，待决定修复。[报告](mini-program/appointment-flow-round3-2026-11-18.md)

- 2026-11-18 预约日期、取消确认及改约刷新四类修复在客户端模块范围回归通过，55 项全部通过。[回归记录](mini-program/appointment-flow-round2-2026-11-18.md#独立回归)

- 2026-11-18 [小程序商城完整复测](mini-program/mall-full-audit-2026-11-18.md)：分类降级及自提待到货独立回归通过，专项 5/5、完整模块 28/28、既有商城 61/61；真机未验证。

- 2026-11-18 预约日期、取消确认及改约刷新四类问题已修复，55 项开发自测通过，待回归。[记录](mini-program/appointment-flow-round2-2026-11-18.md)

- 2026-11-18 小程序预约第二轮分项补测 55 项，50 通过、5 失败，归为 4 类问题待决定修复。[报告](mini-program/appointment-flow-round2-2026-11-18.md)

- 2026-11-18 [商城取消订单与申请退款专项](mini-program/mall-checkout-audit-2026-11-18.md#2026-11-18-商城取消订单与申请退款专项)：取消订单及申请退款客户端独立回归通过，隔离专项 12/12、既有商城模块 40/40；真实取消及退款未验证。

- 2026-11-18 预约结果及入口六项修复逐项回归通过，46 项全部通过。退出及换号的迟到响应专项通过。[回归记录](mini-program/appointment-flow-matrix-2026-11-18.md)

- 2026-11-18 预约结果页与门店、医生、排班加载六项已修复，43 项模块开发自测通过，待回归。[记录](mini-program/appointment-flow-matrix-2026-11-18.md)

- 2026-11-18 预约流程分项补测执行 41 项，35 通过、6 失败。失败集中在门店、医生加载和预约结果页，待选择修复范围。[报告](mini-program/appointment-flow-matrix-2026-11-18.md)

- 2026-11-18 预约列表改约点击截止校验回归通过，38 项客户端模块检查全部通过。[记录](mini-program/appointment-list-cutoff-audit-2026-11-18.md)

- 2026-11-18 [商城支付与补付专项](mini-program/mall-checkout-audit-2026-11-18.md#2026-11-18-商城支付与补付专项检查)：支付及补付独立回归通过，隔离专项 11/11、既有商城模块 40/40；真实微信支付未验证。

- 2026-11-18 列表点击改约已补齐北京时间截止校验，38 项开发自测通过，待回归。[记录](mini-program/appointment-list-cutoff-audit-2026-11-18.md)

- 2026-11-18 列表改约点击截止补测，9 项中 6 项通过、3 项失败，列表过截止仍允许点击跳转待修复。[报告](mini-program/appointment-list-cutoff-audit-2026-11-18.md)

- 2026-11-18 预约截止时间时区修复回归通过，49 项客户端模块检查全部通过。[记录](mini-program/appointment-timezone-2026-11-18.md)

- 2026-11-18 预约截止时间统一按北京时间判断，三时区 9 项自测通过，待回归。[记录](mini-program/appointment-timezone-2026-11-18.md)

- 2026-11-18 [小程序商城下单流程测试](mini-program/mall-checkout-audit-2026-11-18.md)：双结算实例重复创建请求客户端模块独立回归通过，新增时序 5/5、既有脚本 20/20；真实订单及支付未验证。

- 2026-11-18 预约操作时区补测，9 项中 6 项通过、3 项失败，非北京时间设备上的入口显示问题待修复。[报告](mini-program/appointment-timezone-2026-11-18.md)

- 2026-11-18 已确认列表操作和已退款详情通过客户端模块回归，40 项全部通过。[回归记录](mini-program/appointment-status-consistency-2026-11-18.md)

- 2026-11-18 已确认列表操作与已退款详情修复完成，11 项开发自测通过，待回归。[记录](mini-program/appointment-status-consistency-2026-11-18.md)

- 2026-11-18 [微信通知逐项复测 5：推广资格生效](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-微信通知逐项复测-5推广资格生效)：隔离专项 12/12；订阅、两端绑定与跳转、审计故障及后台记录通过，真实微信验收受阻。

- 2026-11-18 预约状态一致性补测 5 项，3 项通过、2 项失败，已确认及已退款入口不一致待修复。[报告](mini-program/appointment-status-consistency-2026-11-18.md)

- 2026-11-18 [微信通知逐项复测 4：提现到账](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-微信通知逐项复测-4提现到账)：隔离专项 9/9；订阅、到账发送跳转、审计失败及后台记录通过，共用模板限制复核，真实微信验收受阻。

- 2026-11-18 [微信通知逐项复测 3：提现审核结果](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-微信通知逐项复测-3提现审核结果)：隔离专项 9/9；订阅、通过和驳回发送、审计失败及后台记录通过，真实微信验收受阻。

- 2026-11-18 已签到按钮和取消错误提示通过客户端模块回归，34 项全部通过。[回归记录](mini-program/appointment-detail-actions-2026-11-18.md)

- 2026-11-18 [微信通知逐项复测 2：发货通知](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-微信通知逐项复测-2发货通知)：隔离专项 10/10；下单、补付、发送跳转、审计故障及后台记录通过，真实微信验收受阻。

- 2026-11-18 已签到按钮及取消错误提示已修复，5 项开发自测通过，待回归。[记录](mini-program/appointment-detail-actions-2026-11-18.md)

- 2026-11-18 预约详情补测 5 项，3 项通过、2 项失败。已签到按钮状态和取消错误提示待修复。[报告](mini-program/appointment-detail-actions-2026-11-18.md)

- 2026-11-18 [微信通知逐项复测 1：就诊提醒](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-微信通知逐项复测-1就诊提醒)：隔离专项 7/7；补订阅、改期、未授权暂停与恢复及后台记录通过，真实微信验收受阻。

- 2026-11-18 预约会话失效与改约返回在客户端模块范围回归通过，33 项全部通过。[回归记录](mini-program/appointment-session-boundary-2026-11-18.md)

- 2026-11-18 预约会话失效和改约返回三类问题已修复，33 项开发自测通过，待回归。[修复记录](mini-program/appointment-session-boundary-2026-11-18.md)

- 2026-11-18 预约会话与改约返回补测 4 项失败，3 类问题待修复。[报告](mini-program/appointment-session-boundary-2026-11-18.md)

- 2026-11-18 [推广资格生效微信通知专项测试](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-推广资格生效通知专项测试)：隔离模块独立回归 8/8 通过；两端推广中心路径正确，审计失败不影响发送，未发送原因可查；真实微信未验证。

- 2026-11-18 预约确认页两项时序修复在客户端模块范围回归通过，38 项全部通过。[回归记录](mini-program/appointment-confirm-timing-2026-11-18.md)

- 2026-11-18 预约确认页两项时序问题已修复，待回归。38 项模块开发自测通过。[修复记录](mini-program/appointment-confirm-timing-2026-11-18.md)

- 2026-11-18 预约确认页时序补测。既有 34 项通过，新增 3 项中 2 项失败。就诊人换序错选和草稿重读静默中止待修复。[结果](mini-program/appointment-confirm-timing-2026-11-18.md)

- 2026-11-18 预约重试去重回归通过。隔离库验证丢失响应、并发、其他就诊人及取消后重约，客户端 34 项通过。[回归记录](mini-program/appointment-followup-2026-11-18.md)

- 2026-11-18 预约重试重复建单已修复，待回归。隔离 MySQL 3 项及客户端 34 项开发自测通过。[修复记录](mini-program/appointment-followup-2026-11-18.md)

- 2026-11-18 [提现到账微信通知专项测试](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-提现到账通知专项测试)：审计失败漏发及三种跳过无记录已修复、待回归；隔离开发自测 5/5，真实微信验证受阻。

- 2026-11-18 预约补充回归客户端 33 项通过。隔离 MySQL 复现首次写库但响应丢失后，相同请求在有容量时重复建单，后端待修复。[回归结果](mini-program/appointment-followup-2026-11-18.md)

- 2026-11-18 预约时段残留和原草稿超时重提保护已修复，待回归。4 项专项和 29 项既有模块检查通过。[修复记录](mini-program/appointment-followup-2026-11-18.md)

- 2026-11-18 [预约时段刷新与超时补充测试](mini-program/appointment-followup-2026-11-18.md)复现两个时段残留问题，待修复。超时重提会发送第二次创建请求，重复建单待验证。

- 2026-11-18 [提现审核结果微信通知专项测试](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-提现审核结果通知专项测试)：隔离模块独立回归 6/6 通过；通过和驳回均不受审计失败影响，后台记录可查原因；真机验证受阻。

- 2026-11-18 预约支付、取消与改约六类修复在客户端模块范围回归通过。83项全部通过，含原8个失败断言。真机及真实资金链路尚未验证。[修复及回归记录](mini-program/appointment-actions-fix-2026-11-18.md)

- 2026-11-18 [预约支付、取消与改约六类问题修复](mini-program/appointment-actions-fix-2026-11-18.md)：APT-1118-07～12已实现、待回归；原8个失败断言及相关83项模块开发自测全部通过，改约局部显示已核对；原失败证据保留，独立回归/真实微信及资金未验证。

- 2026-11-18 [微信发货通知专项测试](mini-program/wechat-notification-audit-2026-11-18.md#2026-11-18-发货通知专项测试)：发货通知隔离模块独立回归 6/6 通过；审计延迟失败不影响发货与发送、后台可读未发送原因；真实微信验证受阻。

- 2026-11-18 [预约支付、取消与改约补充检查](mini-program/appointment-deep-audit-2026-11-18.md)：原62项仍通过；新增12项4通过/8失败，涉及支付锁、换号后支付/取消回调、改约日期失效及延迟操作6类模块问题（APT-1118-07～12），待修复；未验证真机或真实资金影响。

- 2026-11-18 [预约流程第二轮独立回归](mini-program/appointment-regression-02-2026-11-18.md)：客户端模块范围回归通过，62项全部通过；APT-1118-06原两种失败场景通过，测试桩适配和原失败证据保留；真实微信/实际预约支付/真机未验收。

- 2026-11-18 [预约确认页就诊人隔离修复](mini-program/appointment-patient-isolation-fix-2026-11-18.md)：APT-1118-06已修复、待回归；8项针对性开发自测通过，加载/错误/新账号成员显示已做浏览器局部预览核对，旧失败证据保留，独立回归及真机未执行。

- 2026-11-18 [预约流程修复独立回归](mini-program/appointment-regression-2026-11-18.md)：整体回归不通过，54项52通过/2失败；原五类修复模块回归通过，新增APT-1118-06：换号加载期间及失败后仍显示旧就诊人。未修改业务代码，真机/实际预约支付未验证。

- 2026-11-18 [预约流程五类问题修复](mini-program/appointment-fix-2026-11-18.md)：APT-1118-01～05已实现、待回归；原6个失败断言及相关48项模块开发自测全部通过，三种显示状态局部预览核对完成；初次证据保留，真实微信/预约/支付和独立回归未执行。

- 2026-11-18 [小程序预约流程检查](mini-program/appointment-audit-2026-11-18.md)：41项模块检查35通过/6失败，涉及续期加载、家人选择、详情旧响应及跨账号提交回调5类问题；6项本地只读HTTP符合预期。仅测试记录，未修复，真实微信/预约/支付及跨账号真机路径未验证。

- 2026-11-18 [登录会话第二轮独立回归](mini-program/login-session-regression-02-2026-11-18.md)：客户端模块范围回归通过，147项全部通过；原账号切换两个失败场景已通过，原失败证据保留；真实微信/真机未验收。

- 2026-11-18 [账号切换残留未读角标修复](mini-program/login-badges-fix-2026-11-18.md)：LOGIN-1118-03-A后续第二轮模块独立回归通过，147项全部通过；原失败及开发自测证据保留，真机未验收。

- 2026-11-18 [微信订阅消息专项检查](mini-program/wechat-notification-audit-2026-11-18.md)：在途旧 43101 专项第二轮独立回归通过，后端模块 4/4；保留上轮失败证据，真实 MySQL 行锁和微信送达未验证。

- 2026-11-18 [小程序登录会话独立回归](mini-program/login-session-regression-2026-11-18.md)：整体回归不通过；01/02模块回归通过，03账号切换角标隔离遗漏。141项模块检查139通过/2失败，未修改产品代码，真实微信/真机未验收；[初测与修复历史](mini-program/login-session-2026-11-18.md)保留。

- [售后微调复查闭环](admin/after-sales-adjustment-2026-11-07.md)：待回归；16项隔离HTTP、5项组件预览、类型检查与构建通过，后端已重启。

- 2026-11-07 [交付简化与售后衔接](admin/delivery-simplified-2026-11-07.md)：待回归；9项实际HTTP开发自测、4项组件预览及Excel文件解析通过，本地后端已重启。

- 2026-11-07 [取模单文本录入](admin/mold-simple-2026-11-07.md)：待回归；5项隔离HTTP自测、2项组件预览/导出及类型检查通过；本地后端已重启。

- 2026-11-07 [订单收款/退款操作人](admin/order-payment-operator-2026-11-07.md)：待回归；10 项隔离接口/业务模块自测、5 项组件预览通过，商城及历史预约兼容路径覆盖，无真实资金；本地后端已重启。

- 2026-11-07 [预约收款/退款操作人](admin/appointment-charge-operator-2026-11-07.md)：待回归；13项隔离接口/模拟支付、4项组件预览及类型检查通过，本地字段升级并重启。

- 2026-11-07 [取消/未到诊退款专项回归](admin/appointment-terminal-refund-regression-2026-11-07.md)：限定范围回归通过，10项隔离接口（含金额快照及模拟微信渠道）、3项组件检查通过；未操作真实资金。

- 2026-11-06 [取消/未到诊确认退款](admin/appointment-terminal-refund-2026-11-06.md)：2026-11-07限定范围回归通过，见退款专项回归记录；原开发自测记录保留。

- 2026-11-06 [自动未到诊退款准备统一](backend-api/no-show-refund-2026-11-06.md)：待回归；8项隔离接口/业务模块开发自测通过，微信渠道模拟，未动真实资金。

- 2026-11-06 [历史预约查看就诊档案](admin/appointment-history-archive-2026-11-06.md)：待回归；7 项真实接口、4 项界面预览及类型检查通过，本地后端重启受审批阻碍。

- 2026-11-06 [七项数据完整性失败复查](mini-program/data-integrity-seven-2026-11-06.md)：待回归；七项均为过期测试前提/断言，修正并新增账号切换等边界后 25/25 开发自测通过，未改动业务代码。

- 2026-11-06 [性别未设置与资料一致性](mini-program/gender-unset-2026-11-06.md)：待回归；4 项实际接口、2 项小程序函数、两端布局预览和类型检查通过；既有完整性套件 7 项旧失败保持，不计通过。

- 2026-11-06 [就诊记录场景文案](admin/appointment-visit-timeline-2026-11-06.md)：待回归；直接接诊在签到节点标注已跳过，真实节点留时；4 项真实接口、详情预览、8 项既有逻辑与类型检查通过，本地后端已重启。

- 2026-11-06 [新建预约手机号搜索患者](admin/appointment-patient-phone-search-2026-11-06.md)：待回归；8 项真实接口、实际组件模拟预览和类型检查通过；兼容加密完整手机号与明文数据，保留范围校验及脱敏，本地后端已重启。

- 2026-11-06 [预约完成与额外收费解绑](admin/appointment-cashier-separation-2026-11-06.md)：真实接口专项回归通过；12 项实际 HTTP/MySQL 检查、14 项逻辑检查通过，5005 后端已重启；此前 4 页面模拟预览及类型检查通过，未执行真实微信支付。

- 2026-11-06 [235条注册登录可达性逐项审查](mini-program/registration-login-235-reachability-audit-2026-11-06.md)：235条全部审查，68业务入口候选/108安全故障/29真实环境/30前提待证；不以SQL造数确认业务缺陷。

- 2026-11-06 [原20条P0按业务API创建数据重测](mini-program/registration-login-p0-api-retest-2026-11-06.md)：12条业务API检查及1条受控网络恢复通过、7条待验证；无新确认缺陷，其余215条未执行；真实微信/UI未验证，临时库已清理。

- 2026-11-06 [注册登录测试方法纠正与API可达性](mini-program/registration-login-reachability-2026-11-06.md)：后续业务状态只经页面/业务接口产生；REG-P0-02待验证，保留旧证据；受控并发API变体可产生重复及删除，但真实微信/页面前提未验证。

## 业务测试的数据与结论约束

- 不直接INSERT/UPDATE业务表来构造业务前提；通过页面或实际业务接口创建数据。数据库仅用于读取证据和必要隔离环境初始化/清理。
- 先记录前置状态的产生步骤和证据，再执行目标场景；无法证明可达的场景标为待验证，不据此确认业务缺陷。
- 历史SQL造数检查只保留为模块级证据，不作为业务端到端通过或失败。模拟授权、接口流程与真机页面必须分别标注。


- 2026-11-06 [小程序通知中心剩余项完成核对](mini-program/notification-center-completion-2026-11-06.md)：实现完成、待回归；主agent复核并重跑41项实际API/WS/故障恢复及1项并发模块检查通过，可靠性核心独立限定回归通过；原生微信及生产支付未执行。


- 2026-11-06 [小程序注册登录第二批10条P0测试](mini-program/registration-login-p0-batch02-2026-11-06.md)：原隔离模块检查9通过/1条件性失败；REG-P0-02改为待验证，受控并发API变体可观察删除，真实微信/页面可达性未验证；临时库已清理，微信真实授权未测。

- 2026-11-06 [授权换号同步本人档案独立回归](mini-program/registration-login-phone-regression-2026-11-06.md)：REG-P0-01回归通过（接口/隔离库范围），原失败场景及相关边界5项检查全部通过；微信上游模拟，真机未验证，临时库已清理。

- 2026-11-06 [授权换号同步本人档案修复](mini-program/registration-login-phone-fix-2026-11-06.md)：REG-P0-01后续独立回归通过（接口/隔离库）；原开发自测通过，资料/家庭成员保留、单层加密及只读续期检查通过；独立回归见新报告，真机未验证。

- 2026-11-06 [小程序注册登录首批10条P0执行](mini-program/registration-login-p0-batch01-2026-11-06.md)：接口/隔离库范围9通过、1不通过；REG-P0-01更换授权号码后本人档案仍保留旧号码，中风险、后续独立回归通过（接口/隔离库范围）；微信上游模拟，真机未测试，临时库已清理。

- 2026-11-06 [小程序注册、登录场景用例及覆盖矩阵（第二版）](mini-program/registration-login-scenarios-2026-11-06.md)：235条独立场景，覆盖13个功能域；原20条已按新标准重做：13限定范围通过、7待验证；旧证据保留，其余215条未执行；现行路径见235条逐项审查；6项规则待确认，真机未验收。

- 2026-11-06 [小程序注册、登录测试用例](mini-program/registration-login-cases-2026-11-06.md)：完成50条用例编写，全部未测试；未执行注册登录或回归，不变更历史缺陷结论。

- 2026-11-06 [邀请页诊断移除与资源大小检查](mini-program/invite-cleanup-2026-11-06.md)：待回归；诊断已移除；纠正资源总量检查，媒体从 299.2 KiB 降至 181.2 KiB，16 项开发自测和项目校验通过，微信工具重新扫描待验证。

- 2026-11-05 [公网域名统一](backend-api/public-domain-2026-11-05.md)：待回归；20项定向开发自测通过，管理后台构建通过，推广员端打包通过但完整类型检查受工具兼容问题阻碍，生产真机未验证。

- 2026-11-05 [邀请页真机诊断提示](mini-program/invite-code-diagnosis-2026-11-05.md)：待回归；记录接口、下载和解码错误，支持复制/重查，10项开发自测及320/375px浏览器排版检查通过，真机待验证。


- 2026-11-05 [邀请小程序码缓存取码修复](mini-program/invite-code-diagnosis-2026-11-05.md)：待回归；后台按需生成、客户端本地复用，6项定向开发自测通过，生产真机未核验。

- 2026-11-05 [邀请分享封面资源超限](mini-program/invite-resource-size-2026-11-05.md)：待回归；封面从 469 KiB 压缩至 63.5 KiB，70 项资源无超限，开发者工具重新扫描待执行。

- 2026-11-05 [邀请页、海报与分享卡片统一](mini-program/invite-redesign-2026-11-05.md)：待回归；主题蓝与圆角 Logo、好眠文案统一，专项及浏览器预览自测通过，真机待验证。

- 2026-11-05 [接口旧默认头像统一](backend-api/default-avatar-2026-11-05.md)：待回归；已知旧头像地址统一新版Logo，隔离HTTP及图片接口开发验证通过。

- 2026-11-05 [小程序品牌素材遗漏](mini-program/brand-assets-2026-11-05.md)：待回归；统一官方及默认头像、旧URL与海报品牌图，专项及画布预览完成，原生真机待验证。

- 2026-11-05 [小程序获取排班日期失败](mini-program/schedule-dates-2026-11-05.md)：待回归；补齐未定义的today，5项隔离子用例及本地真实接口开发自测通过。

- 2026-11-05 [社区富文本工具分包归属](mini-program/community-richtext-subpackage-2026-11-05.md)：待回归；工具移入社区分包，路径及内容检查通过，既有专项4项通过、1项资料缺失跳过，开发者工具重新扫描待执行。

- 2026-11-05 [微信注册患者手机号重复加密](backend-api/wechat-patient-phone-2026-11-05.md)：待回归；修复重复加密及历史号码，8项隔离接口子用例和119项客户端开发自测通过。

- 2026-11-05 [划扣费用三种支付方式](admin/checkout-three-payment-methods-2026-11-05.md)：待回归；统一现金、小程序及微信扫码支付，页面开发自测通过。

- 2026-11-05 [设备订单自动进入交付管理](admin/device-fulfillment-entry-2026-11-05.md)：待回归；门诊设备订单支付后自动建单、分类快照及手动校验，8 项隔离子用例、页面与构建开发自测通过。

- 2026-11-05 [初次治疗建档迁移交付管理](admin/fulfillment-treatment-2026-11-05.md)：待回归；完成试戴同步患者设备、治疗和随访数据，隔离事务及页面开发自测、构建通过。

- 2026-11-05 [呼叫提示精简](admin/call-notice-2026-11-05.md)：待回归；仅显示一条播报正文，模板编译和模拟浏览器开发自测通过。

- 2026-11-05 [签到体征读取失败](admin/pre-exam-read-2026-11-05.md)：待回归；补齐预约ID，5项隔离数据库开发自测通过。

- 2026-11-05 [看板与分销增长百分比](admin/distribution-cleanup-diagnosis-2026-11-04.md)：待回归；上期零、本期非零统一+100%，到诊率改用相对增长百分比，专项开发自测通过。

- 2026-11-04 [分销展示及独立推广员清理](admin/distribution-cleanup-diagnosis-2026-11-04.md)：待回归；分销总览对齐数据看板的日/周/月统计、增长与布局，独立推广员清理选项保留；开发自测及构建通过。

- 2026-11-04 [微信续期禁止注册建档](backend-api/wechat-refresh-no-registration-2026-11-04.md)：待回归；续期仅恢复已验证手机号的既有账号，6项集成子用例和119项客户端检查通过，未操作生产数据。

- 2026-11-04 [全表字段用途只读检查](backend-api/unused-fields-audit-2026-11-04.md)：盘点81表770字段，7项未消费候选、3项履约待确认项；仅检查与记录，未修改代码或数据库。

- 2026-11-04 [数据库结构按部署代码同步](backend-api/schema-sync-2026-11-04.md)：待回归：新增 SCHEMA-REG-02 参考库默认排序规则修复；原 SCHEMA-REG-01 的25项隔离回归通过结论保留，未操作生产库。

- 2026-10-29 [PC社區官方徽標](patient-web/community-official-badge-2026-10-29.md)：列表及詳情對齊小程序徽標，4項代碼自測及構建通過，待回歸。

- 2026-10-29 [小程序社區圖文與官方徽標](mini-program/community-richtext-official-2026-10-29.md)：修正正文展示分支、獨立官方徽標，5項代碼測試通過，待回歸。

- 2026-10-29 [文章圖文正文樣式](patient-web/article-rich-text-2026-10-29.md)：撤回專用問答渲染，將樣式存入圖文正文，原文保留，自測完成待回歸。

- 2026-10-29 [社區問答原文還原](admin/community-qa-source-restore-2026-10-29.md)：本地30篇恢復Word原始問答，逐字核對完成，待回歸。

- 2026-10-29 [科普文章發布者](admin/article-publisher-2026-10-29.md)：後台選擇發布者、默認品牌及前台官方身份，開發自測完成，待回歸。

- 2026-10-29 [PC扫码登录移除与注册核对](patient-web/wechat-login-removal-2026-10-29.md)：保留密码登录，扫码接口下线，108项自动检查、9项浏览器及4项HTTP检查通过，待回归。

- 2026-10-29 [项目品牌Logo统一替换](brand-logo-replacement-2026-10-29.md)：指定Logo覆盖各端品牌、默认图、二维码中心图及favicon，开发自测完成，待回归。

- 2026-10-29 [头像兜底与网站图标](patient-web/avatar-favicon-2026-10-29.md)：账户头像统一兜底并接入项目favicon，28项专项、6项首页检查与119项自动检查通过，待回归。

- 2026-10-29 [首页头像失败占位修复](patient-web/home-avatar-fallback-2026-10-29.md)：修正昵称竖排放大，开发/生产预览6项及119项自动检查通过，待回归。

- 2026-10-28 [PC全页面独立入口按钮化](patient-web/entry-buttons-2026-10-28.md)：页头/列表/管理等操作统一描边按钮；59项模板与契约检查、100项隔离浏览器检查及构建通过，待回归。

- 2026-10-28 [ESS评估报告对齐小程序](patient-web/ess-report-2026-10-28.md)：评分解读、答案回顾和分级建议；6项定向检查、5项隔离浏览器检查及构建通过，待回归。

- 2026-10-28 [本地项目启动检查](local-services-2026-10-28.md)：四个网页入口、后端就绪及公开 API 代理可访问；小程序自动打开受工具权限阻碍，未做业务回归。

- 2026-10-28 [AI鼾声分析浅色页面](patient-web/snore-recording-layout-2026-10-28.md)：对齐小程序录音交互及暂停/继续，开发自测完成，待回归。

- 2026-10-28 [预约列表对齐小程序](patient-web/appointment-list-2026-10-28.md)：字段、分组、状态和操作条件调整，待回归。

- 2026-10-28 [预约详情对齐小程序](patient-web/appointment-detail-2026-10-28.md)：状态、分区和操作入口调整；开发自测完成，待回归。

- 2026-10-28 [医生详情与时段预约整合](patient-web/doctor-booking-2026-10-28.md)：同页选时段、弹窗确认、复用提交保护；开发自测完成，待回归。

- 2026-10-28 [门店与医生对齐小程序](patient-web/clinic-layout-2026-10-28.md)：门店/医生卡片及详情调整，开发自测通过，待回归。

- 2026-10-28 [PC协议及隐私政策业务核对稿](patient-web/legal-rewrite-2026-10-28.md)：各14节、本地预览完成，正式部署与授权事实待核实；待回归。

- 2026-10-28 [全站就诊人平铺选择](patient-web/patient-options-2026-10-28.md)：13个页面入口统一，18项专项及33项治疗浏览器开发自测通过，待回归。

- 2026-10-28 [社区帖子整卡点击](patient-web/community-card-click-2026-10-28.md)：卡片留白、摘要及作者区域支持打开详情，开发自测完成，待回归。

- 2026-10-28 [商城商品布局与图文详情](patient-web/shop-layout-2026-10-28.md)：对齐小程序封面、无图底色、144字摘要、完整图文及购买按钮，待回归。

- 2026-10-28 [页内操作保留滚动位置](patient-web/operation-scroll-2026-10-28.md)：社区互动局部更新，同页数据更新不回顶，开发自测完成，待回归。

- 2026-10-28 [PC佩戴打卡右侧抽屉](patient-web/wearing-drawer-2026-10-28.md)：保留当前页、固定保存区及小程序打卡交互；开发自测通过，待回归。

- 2026-10-28 [PC治疗板块对齐小程序](patient-web/treatment-parity-2026-10-28.md)：总览/日历/打卡/趋势/报告/时间线/医嘱/设备调整；未绑定设备也可打卡；本轮89项检查、21项治疗及20项抽屉浏览器开发自测与构建通过；历史7项真实本地集成通过，待回归。

- 2026-10-28 [PC患者端本地模拟登录](patient-web/local-mock-login-2026-10-28.md)：仅本地开发入口、真实独立账号及会话隔离；69项检查、生产构建及代理HTTP自测通过，待回归。

- 2026-10-28 [小程序本地模拟登录](mini-program/local-mock-login-2026-10-28.md)：独立本地账号、正常业务接口与环境隔离；119项登录、4项环境、专项及本地HTTP自测通过，待回归，开发者工具/真机未验收。

- 2026-10-27 [独立 PC 患者端实现](patient-web/implementation-2026-10-27.md)：41 个路由入口接入现有小程序 API，保留预约状态、不实现 PC 支付；60 项模板/隔离处理器、74 项浏览器、22 项本地真实接口开发自检通过，状态待回归；微信网站应用配置及真实扫码仍受阻。

- 2026-10-24 [推广小程序码项目Logo](promoter/qr-brand-logo-2026-10-24.md)：运营新建/查看、推广概览及两端下载统一项目考拉Logo；两端Vite打包与定向合成逻辑自测通过，视觉和真机扫码待验收，状态待回归。

- 2026-10-24 [小程序正式 API 域名迁移](mini-program/production-domain-migration-2026-10-24.md)：正式 API 已切换到 `https://m.xingkangming.com/api/v1`，物理真机预览现强制忽略本地 API 历史缓存；线上门店及登录代理可达、4项环境隔离检查通过，微信公众平台合法域名、WebSocket和重新扫码后的真机链路仍待回归。

- 2026-10-24 [微信订阅通知触发实现与回归](mini-program/wechat-notification-trigger-implementation-2026-10-24.md)：五类通知的100项自动化及触发点专项检查通过；当前服务模板映射为空且数据库集成权限受阻，真实微信与业务写链路无法验收，状态验证受阻。

- 2026-10-24 [微信通知顶级路由调整](admin/wechat-notification-route-fix-2026-10-24.md)：将运营后台微信通知由 `/settings/wechat-notifications` 调整为与权限管理、操作日志同级的 `/wechat-notifications`；路径检索和生产构建通过，状态待回归。

- 2026-10-24 [微信订阅消息条目移除](admin/wechat-subscription-removal-2026-10-24.md)：累计移除13类微信订阅消息的配置、发送和授权入口，保留就诊提醒及原业务/站内通知；语法、4项单测与后台构建通过，数据库集成测试受MySQL权限阻碍，状态待回归。

- 2026-10-24 [推广员重置密码后登录失败排查](promoter/password-reset-login-2026-10-24.md)：隔离MySQL实际处理器验证新密码成功、旧密码失效；用户实际失败尚未复现，待登录账号类型及环境确认，验证受阻，未修改业务密码。

- 2026-10-24 [推广端患者管理查看详情功能](promoter/patient-detail-feature-01.md)：已补齐三个标签页、字段对接、只读病历及归属校验，去除指定模块和业务按钮；Vite与限定只读查询自测通过，完整类型构建受工具链阻碍，真机/视觉与真实推广关联链路未验收，状态待回归。

- 2026-10-24 [运营后台诊疗录入页面持续加载修复](admin/appointment-emr-loading-fix-01.md)：修复诊疗录入页面（/appointment/emr/:id）因 activeTreatment.start_date 为 undefined 导致 substring 抛出未捕获 TypeError 进而阻塞 Vue 模板渲染持续停留在 Loading 态缺陷；前端封装安全 formatDate 防崩转换与参数校验，后端补齐治疗启动日期 start_date 别名映射及预约医生门店关联，CDP 真实 Chrome 测试与 Vite 构建通过，状态待回归。

- 2026-10-23 [运营后台数据库结构自检与初始化同步功能](admin/database-sync-feature-01.md)：实现方案1「运营后台一键结构自检与初始化」；在 db.js 导出 syncDatabaseSchema 核心自愈与检查方法，新增 POST /api/admin/database/sync 超管专属接口及审计日志记录；在管理后台「系统设置 -> 数据库工具」中增加「一键结构自检与同步」操作、安全确认对话框与结果完成对话框；Vite 生产打包通过，集成测试全量通过，状态待回归。

- 2026-10-23 [正式环境患者列表500根因剖析与诊断报告](admin/patient-list-production-diagnosis-2026-10-23.md)：剖析正式环境接口 GET /api/admin/patients 报 500（获取患者列表失败）原因；确认根因为 patient_crm_records 的 follower_id 字段重命名迁移语法不兼容/外键约束静默失败、appointments 表缺少 source 增量字段及评估表关联字段；已在 db.js 中增加双版本兼容自愈迁移与详细 SQL 错误日志，状态待回归。

- 2026-10-23 [持续鼾声检测、环境音防误判与呼吸暂停识别修复](mini-program/snore-continuous-sound-fix-01.md)：修复持续播放鼻鼾底噪推高漏检（11%）、纯环境音录制误判（72%）、过零率硬过滤误杀鼻鼾声导致占比始终为0%并连带呼吸暂停归零（0次）缺陷；引入平稳环境白噪音硬门禁、频域与过零率平滑融合评分、自适应静音底噪门槛与平滑复苏窗口，7项专项单测与既有全量自动化通过，状态待回归，真机声学待验收。

- 2026-10-23 [AI鼾声分析分贝计算校准修复](mini-program/snore-decibel-calibration-fix-01.md)：修复原计算公式对数压缩失真导致无声30分贝、放音仅38分贝（外部实测70多分贝）以及下游鼾声识别失效问题；按标准物理声学 96dB SPL 灵敏度偏置校准，定向校准套件 7 项断言及 3 套既有鼾声自动化套件（46项）全量通过，状态待回归，真机声学待验收。

- 2026-10-23 [录音页实时分贝与峰值显示](mini-program/snore-live-meter-2026-10-23.md)：录音过程中实时计算并展示当前声音分贝（与96dB SPL校准公式对齐）及最高峰值，便于与其他声级计工具实时对比；定向测试7项及既有自动化回归全量通过，状态待回归，真机声学待验收。

- 2026-10-23 [录音音量与鼾声漏检修复](mini-program/snore-audio-level-fix-2026-10-23.md)：PCM真实电平/峰值、自适应背景阈值、实时反馈和版本化报告已实现，状态待回归；定向自测与MySQL存取通过，真机及视觉未验收，完整构建受既有类型工具链阻碍。

- 2026-10-23 [后台推广员小程序码预约来源与预约管理展示](admin/appointment-referral-promoter-01.md)：通过后台创建推广员的小程序编码预约时，小程序端全面支持页面顶层参数、多层解码及多键值捕获，并在预约创建时自动附加推广码；后端更新预约归属并联合匹配，预约管理列表与详情清晰展示推荐人姓名/推广码并支持多条件搜索；多套单测与集成测试通过，Vite构建通过，真机待回归，状态待回归。

- 2026-10-23 [小程序登录页面手机号密码登录功能移除](mini-program/login-password-removal-01.md)：移除小程序登录页面的手机号密码登录入口、弹窗及相关处理逻辑，统一使用微信手机号快捷登录；保留快捷授权、协议弹窗、底层会话及非页面业务逻辑，综合单测 119 项全量通过，真机视觉验证受阻，状态待回归。

- 2026-10-24 [运营后台叫号普通话修复](admin/appointment-call-mandarin-fix-01.md)：修复系统语言代码下划线（zh_CN）、macOS默认粤语音色（Sinji）遗漏及Chromium冷启动异步列表返回空导致的粤语回退问题；引入音色评分体系、全平台方言黑名单及冷启动容错，CDP真实Chrome测试与Vite构建通过，状态待回归。

- 2026-10-23 [预约详情收银规则一致性修复](admin/appointment-detail-checkout-consistency-fix-01.md)：详情页固定项目、三种支付方式、小程序待支付与扫码打印逻辑均与列表对齐；类型检查、构建及运行页检查通过，真实交易未执行、视觉验证受环境阻碍，状态待回归。

- 2026-10-23 [新建预约与挂号收银固定项目修复](admin/appointment-registration-fixed-items-fix-01.md)：列表挂号收银与新建预约已复用同一收银面板，只保留现金和小程序支付，并禁止添加、删除、配送及修改数量；类型检查、构建和运行页检查通过，视觉验证受环境阻碍，状态待回归。

- 2026-10-23 [预约列表收银结算扫码支付修复](admin/appointment-list-native-qr-payment-fix-01.md)：新增微信扫码支付、真实支付状态轮询及右下角二维码打印；类型检查、构建和运行页检查通过，真实交易未执行、视觉验证受环境阻碍，状态待回归。

- 2026-10-23 [预约列表挂号收费付款方式修复](admin/appointment-list-payment-methods-fix-01.md)：挂号收银/收银结算统一为现金和小程序支付并默认现金；类型检查、生产构建和运行页检查通过，视觉验证受工具环境阻碍，状态待回归。

- 2026-10-23 [新建预约付款方式与待付款通知修复](admin/appointment-create-payment-methods-fix-01.md)：新建预约仅保留现金与小程序支付并默认现金；小程序待支付订单接入预约详情微信通知。类型检查、生产构建、语法及4项通知单测通过，数据库集成与视觉验证受环境阻碍，状态待回归。

- 2026-10-23 [未使用独立收银页面移除](admin/unused-checkout-page-removal-01.md)：已删除无菜单、按钮或程序跳转引用的 `/appointment/checkout` 页面及路由；现有五个收银入口、订单续付与共享支付能力仍保留，生产构建通过，视觉验证受工具环境阻碍，状态待回归。

- 2026-10-23 [推广员列表身份信息布局修复](admin/promoter-list-identity-layout-fix-01.md)：固定姓名、联系电话、来源/账号显示顺序，空手机号显示占位，失效头像回退姓名首字；管理后台生产构建通过，实际浏览器视觉检查因 Computer Use/CUA 初始化失败受阻，状态待回归。

- 2026-10-23 [推广等级无效比例常量清理](backend-api/distributor-level-unused-rates-cleanup-01.md)：移除未参与佣金计算的等级比例预留值，仅保留等级中文名称映射；语法、定向测试及残留检索通过，状态待回归。

- 2026-10-23 [推广员小程序码弹窗布局修复](admin/promoter-qr-dialog-fix-01.md)：修复固定操作列穿透遮罩、二维码与下载按钮同行导致的横向溢出；管理后台生产构建通过，浏览器视觉检查工具初始化失败，状态待回归。

- 2026-10-23 [推广概览小程序码展示与下载修复](promoter/dashboard-qr-display-fix-01.md)：推广码改为概览顶部直接展示并支持下载，补充加载、失败重试及窄屏布局；推广端生产构建通过，浏览器视觉检查因 Computer Use 初始化失败而受阻，真实微信二维码未冒充验收，状态待回归。

- 2026-10-23 [后台独立推广员实现与开发自测](backend-promoter-implementation-2026-10-23.md)：运营创建账号、预约码归因、独立登录、X/Y及层级佣金接入；实现完成、待独立回归。真实微信及视觉链路未验收。

- 2026-10-22 ADMIN-ENV-01 已实现、待回归：[跨平台自动化脚本修复记录](admin/env-browser-compat-fix-01.md)。移除硬编码 Windows 路径，增加动态系统 Chrome 检测与环境变量支持；macOS 下 3 个 CDP 脚本自检通过。

- 2026-10-22 [第 11 轮独立回归](2026-10-22-all-defects-regression-11.md)：重新执行 40 个测试套件，713 项断言全部通过；发现新缺陷 [ADMIN-ENV-01](admin/env-browser-compat.md)（管理后台 3 个 CDP 自动化脚本硬编码 Windows 路径，macOS/Linux 执行受阻）；ASMT-08/09 与 PROM-LOGIN-02 保持真实链路验证受阻。

- 2026-10-22 [社区COMM-09～16独立回归](mini-program/community-regression-02.md)：8项限定范围回归通过；22项页面/数据库检查和6项本地HTTP符合预期，16次并发举报只产生1条pending。临时库已清理，无电脑控制，微信真实登录及真机未验收。

- 2026-10-22 [社区第二轮修复](mini-program/community-fix-02.md)：COMM-09～16实现完成、待独立回归，22项既有定向开发自检通过；仅代码/命令行，无新增用例或电脑控制，真机未验收。

- 2026-10-22 [社区第二轮模块测试](mini-program/community-round-02.md)：新增COMM-09～16待修复（中7、低1），涉及详情/互动竞态、404旧内容、分享计数、举报并发与参数类型。22项12通过10失败、6项本地HTTP符合预期；临时库清理完成，未控制电脑或修改业务代码。

- 2026-10-22 [社区COMM-01～08独立回归](mini-program/community-regression-01.md)：8项限定范围回归通过，24项既有检查、1项导航补充和7项本地HTTP符合预期。临时库已清理；无电脑控制，微信真实登录/真机视觉未验收。

- 2026-10-22 [社区COMM-01～08修复](mini-program/community-fix-01.md)：8项实现完成、待回归，24项既有定向开发自检通过，后端已重启健康检查通过；视觉验证因微信开发者工具控制权限缺失受阻，不替代独立回归。

- 2026-10-22 [小程序社区功能测试](mini-program/community.md)：新增COMM-01～08，均中风险待修复。页面/模板及独立真实MySQL共24项检查12通过12失败，另6项本地HTTP符合预期；涉及错误空态、请求竞态、互动回滚、发布跳转、输入校验、审核边界和专家标签。临时库已清理，真机未验收。

- 2026-10-22 [鼾声第三轮独立回归](mini-program/snore-regression-03.md)：SNORE-04、RESULT-01独立真实MySQL/API范围通过，72项隔离、10项数据库/接口/清理检查通过。本地字段及唯一索引确认生效、4项HTTP符合预期，原迁移阻碍解除；有效微信会话及真机端到端仍未验收。

- 2026-10-22 [鼾声运行环境修复](mini-program/snore-runtime-fix-02.md)：本地后端已重启，三个字段及复合唯一索引已生效，报告数量仍为1，健康检查通过。SNORE-04、RESULT-01环境阻碍解除、待独立回归；非真实小程序端到端验收。

- 2026-10-22 [鼾声现有缺陷第二轮回归](mini-program/snore-regression-02.md)：SNORE-04、RESULT-01独立真实MySQL/HTTP范围通过，72项隔离及10项数据库/接口/清理检查通过。本地业务库缺修复字段和唯一索引，当前服务端到端仍受阻；未迁移或重启，临时库已清理。

- 2026-10-22 [预约管理 ADMIN-APPT-01～06 独立回归](admin/appointment.md)：6项在记录范围内回归通过。预约单号命中1条，非法分页/状态返回400，损坏筛选恢复全部，接口阻断显示错误并清空业务行，375px表格可局部滚动，5项权限映射断言通过；列表基线34条、无凭据401，临时账号残留0。真实业务写流转和受限账号未验收。

- 2026-10-22 预约管理 ADMIN-APPT-01～06 已实现、待回归：[修复记录](admin/appointment-fix-01.md)。预约单号搜索、分页/状态校验、缓存归一化、错误与竞态状态、窄屏表格滚动和POST子资源权限映射已处理；后端语法、生产构建、真实接口及隔离Chrome开发自测通过，临时账号残留0。

- 2026-10-22 [AI鼾声流程独立回归](mini-program/snore-flow-regression-01.md)：FLOW-01～05隔离范围回归通过，63项隔离及3项未登录HTTP通过；后端已为18:07启动的PID21172，旧进程阻碍不再适用，迁移/有效账号/真机仍未验收。RESULT-01/SNORE-04真实链路仍受阻；下方记录为历史。

- 2026-10-22 [AI鼾声流程修复](mini-program/snore-flow-fix-01.md)：FLOW-01～05实现完成、待回归，50项开发自测通过；真机视觉、实际设备耗时和真实账号链路未验收。下方首次测试结论保留为历史。

- 2026-10-22 [AI鼾声及报告完整流程](mini-program/snore-flow.md)：新增FLOW-01～05待修复（中5）；103项隔离98通过5失败，3项未登录HTTP通过。涉及自动停止竞争、复测就诊人、预约旧报告、频谱主频及补传确认；真实账号链路和真机未验收，下方既有结论不覆盖新增缺陷。

- 2026-10-22 [运营后台预约管理功能测试](admin/appointment.md)：新增 ADMIN-APPT-01～06（高1、中5），涉及既有预约POST子操作权限误归类、预约单号搜索失效、非法分页500、损坏筛选缓存、接口失败无反馈及375px表格不可达。真实列表34条、首屏30条、无凭据401；未写入业务预约，临时账号残留0。

- 2026-10-22 [录音结果独立回归](mini-program/snore-result-regression-01.md)：72项隔离与1项未登录HTTP通过；RESULT-02～04隔离范围回归通过，RESULT-01隔离通过、真实服务验证受阻（保留此前待回归）。进程早于修复，有效会话、迁移及真机未验收。

- 2026-10-22 [数据看板 DASH-01～05 独立回归](admin/dashboard.md)：5项在记录范围内回归通过。375px卡片/面板宽272px；损坏缓存归一化成功；预约空态可见；阻断订单接口时预约结果不受影响；两轮页面重挂载后Canvas保持1个，资源清理另有源码证据。真实统计接口200/400/401符合预期，临时账号残留0。DASH-05监听器数量、受限角色、复杂统计口径、多浏览器和真实移动设备未验收。

- 2026-10-22 数据看板 DASH-01～05 已实现、待回归：[修复记录](admin/dashboard-fix-01.md)。类型检查、生产构建及隔离Chrome开发自测通过；375px下卡片/面板宽272px，损坏缓存可归一化恢复，临时账号残留0。开发自测不替代独立回归。

- 2026-10-22 [录音结果修复](mini-program/snore-result-fix-01.md)：RESULT-01～04实现完成、待回归；39项开发自测通过。数据库迁移与后端重启未执行，真机视觉及独立回归未验收；下方首次测试状态保留为历史。

- 2026-10-22 [运营端数据看板功能测试](admin/dashboard.md)：新增 DASH-01～05（中3、低2），涉及375px布局严重压缩、损坏持久化值无法自恢复、空列表缺状态、局部列表失败互相牵连及图表资源累积风险。今日/本周/本月真实统计接口均200，非法范围400、无凭据401，1440页面加载成功；临时账号残留0。受限角色、复杂统计口径、故障注入、多浏览器及真实移动设备未验收。

- 2026-10-22 [录音结果分析专项](mini-program/snore-result-functional.md)：RESULT-01～04待修复（中4）；27项隔离23通过4失败，1项未登录HTTP通过。涉及同步前后指数、事件描述、非法分数及列表评级一致性；真机与临床有效性未验收。

- 2026-10-22 [鼾声独立回归](mini-program/snore-regression-01.md)：SNORE-01～03隔离范围回归通过，SNORE-04源码通过、真实服务验证受阻（PID19428启动早于修复，迁移及有效账号链路未验收）。41项隔离与3项HTTP通过，真机未验收。

- 2026-10-22 [运营端 ADMIN-AUTH-06 独立回归](admin/auth.md)：Chrome双标签页范围通过；标签A清除登录态后，标签B由dashboard自动进入login、Token为空且不再显示工作台。过期Token处理保持正常，临时账号残留0。

- 2026-10-22 [鼾声分析修复](mini-program/snore-fix-01.md)：SNORE-01～04源码实现完成、待回归；41项开发自测通过。SNORE-04需要后端重启及新增数据库字段/唯一索引迁移，本轮未执行，真实并发与真机未验收。

- 2026-10-22 运营端 ADMIN-AUTH-06 已实现、待回归：[修复记录](admin/auth-multitab-fix-01.md)。新增storage监听；隔离Chrome原失败场景中另一标签页由dashboard自动进入login、Token为空且不再显示工作台。生产构建通过，开发自检不替代独立回归。

- 2026-10-22 [AI鼾声分析专项](mini-program/snore-functional.md)：新增SNORE-01～04待修复（中4）；44项隔离40通过4失败、3项未登录HTTP通过。涉及短录音停止状态、缺就诊人仍录音、结果测量值缺失、离线重复提交；真实落库与真机未验收。

- 2026-10-22 [运营端浏览器退出与过期专项](admin/auth.md)：新增 ADMIN-AUTH-06 中风险待修复；双标签页Token已删除但另一页仍显示工作台。弹窗与按钮文案可见，JWT周期604800秒，过期七天Token会清理跳登录；弹窗按钮点击、成功提示和确认后跳转验证受阻。

- 2026-10-22 [ESS独立回归](mini-program/ess-regression-01.md)：ESS-01～03在隔离逻辑/模板范围回归通过；50项检查与3项未登录HTTP通过。视觉未验收、ASMT-08/09真实有效账号链路仍受阻。

- 2026-10-22 [ESS修复](mini-program/ess-fix-01.md)：ESS-01～03已实现、待回归；18项相关开发检查通过，视觉验证受阻，独立回归未执行。下方首次测试结论保留为历史。

- 2026-10-22 [ESS量表专项测试](mini-program/ess-functional.md)：新增ESS-01～03待修复（中2、低1），涉及成员切换沿用答案、旧会话失败干扰新提交、加载失败缺原地重试。44项隔离/模板检查41通过3失败，3项未登录HTTP通过；真实账号与真机未验收。

- 2026-10-22 [ASMT-08/09注册尝试](mini-program/assessment-registration-01.md)：用户已授权创建测试账号，但现有注册依赖微信授权且模拟登录禁用；本地wx-login返回400，未获得会话。真实链路继续验证受阻，未绕过认证或写入评估数据。

- 2026-10-22 [运营端登录与会话第3轮独立回归](admin/auth.md)：ADMIN-AUTH-02 API链路通过（登录200、退出前200、退出200、旧Token复用401），临时账号及审计已清理、残留0；ADMIN-AUTH-01～05至此均在已记录范围内通过，非全量模块验收。

- 2026-10-22 [睡眠评估第3轮独立回归](mini-program/assessment-regression-03.md)：ASMT-12～17隔离范围回归通过，原9项保持限定范围通过；56项隔离检查与6项未登录HTTP通过。ASMT-08/09真实有效账号链路仍受阻，真机未验收。

- 2026-10-22 运营端 ADMIN-AUTH-02 验证阻碍已处理、待回归：[记录](admin/auth-logout-verification-fix-01.md)。临时隔离管理员完成登录、退出和旧Token复用开发自检，结果200/200/200/401；测试账号及对应审计已清理，不替代独立回归。

- 2026-10-22 [睡眠评估第2轮修复](mini-program/assessment-fix-02.md)：ASMT-12～17实现完成、待回归；51项相关开发自测通过，独立回归和真机视觉/原生交互未验收。下方第2轮测试失败保留为历史。

- 2026-10-22 [运营端登录与会话第2轮独立回归](admin/auth.md)：ADMIN-AUTH-01、03、04、05限定范围通过；ADMIN-AUTH-02验证受阻。9项HTTP确认无效Token401及来源锁定隔离；无授权管理员Token，退出后旧Token复用未验证。

- 2026-10-22 运营端认证运行阻碍已处理、待回归：[记录](admin/auth-runtime-fix-01.md)。旧PID 1416已替换为当前源码PID 19428；数据库初始化完成，5005和3000代理的无效Token、无凭据退出均返回401。ADMIN-AUTH-01、02、05恢复待回归，开发自检不代替独立回归。

- 2026-10-22 [睡眠评估第2轮功能测试](mini-program/assessment-round-02.md)：新增 ASMT-12～17 待修复（高1、中5）；48项隔离检查40通过8失败、6项真实未登录HTTP通过。ASMT-08/09源码通过，缺有效账号的真实链路验证受阻；其余既有评估问题保持限定范围通过。真机未验收。

- 2026-10-22 [运营端登录与会话第1轮独立回归](admin/auth.md)：ADMIN-AUTH-03、04在源码/生产构建范围通过；ADMIN-AUTH-01、02、05验证受阻。运行中3000/5005仍为修复前响应（无效Token 403、退出接口404），浏览器自动化初始化失败，未冒充完整回归通过。

- 2026-10-22 运营端登录与会话 ADMIN-AUTH-01～05 已实现、待回归：[修复记录](admin/auth-fix-01.md)。后端语法、13项认证静态检查、3项隔离鉴权请求及管理端生产构建通过；运行中后端需重启并迁移，开发自测不替代独立回归。下方首轮问题为历史。

- 2026-10-22 [运行环境修复](backend-api/runtime-refresh-fix-01.md)：复用现有数据库配置并启动当前源码后端（PID 1416），6 项开发启动自检通过，推广代理返回统一 401。ASMT-08/09、PROM-LOGIN-02 待回归；旧登录态可能失效，未进行有效账号独立回归。此前受阻为历史。

- 2026-10-22 [运营端登录与会话功能测试](admin/auth.md)：新增 ADMIN-AUTH-01～05，均待修复（高1、中3、低1），涉及403失效态未清理、退出不撤销JWT、重复提交、已登录回访登录页及锁定策略可滥用。9项真实HTTP检查符合预期响应；无授权账号，成功登录和有效JWT场景受阻。

- 2026-10-22 [第 10 轮独立回归](2026-10-22-all-defects-regression-10.md)：514 项隔离/静态检查、5 项 CSS 规格、33 项 HTTP 符合预期。ASMT-01～07、10、11 限定范围通过；ASMT-08/09 源码通过但真实服务验证受阻，PROM-LOGIN-02 保持受阻。原 50 项保持既定范围通过；未重启服务、未验收真机或真实交易。下方较早状态为历史。

- 2026-10-22 [推广端与运营端登录布局独立回归](promoter/login-layout-compare.md)：PROM-LOGIN-06 限定范围回归通过。两端源码规格一致，3000/3002页面可达，1440×900实际截图确认卡片宽高、居中与间距一致；375/320无头桌面截图仅作一致性对照，真实移动设备未验收。

- 2026-10-22 PROM-LOGIN-06 已实现、待回归：[修复记录](promoter/login-layout-fix-01.md)。运营端与推广端登录卡片已统一为400px border-box、视口最大宽度和480px移动端规则；5项规格对照一致，运营端生产构建通过，视觉未回归。

- 2026-10-22 ASMT-01～11 源码修复完成、待回归：[修复记录](mini-program/assessment-fix-01.md)。44 项相关开发自测通过，未替代独立回归；本地后端未重启，真实录音与视觉未验收。下方首轮失败保留为历史。

- 2026-10-22 [推广端与运营端登录布局规格对比](promoter/login-layout-compare.md)：确认 PROM-LOGIN-06 中风险、待修复。运营端登录卡片默认 content-box，桌面外宽约 480px；推广端为 border-box，外宽 400px，两端相差约 80px；移动端响应式规则也不一致。实际截图与 computed style 未验收。

- 2026-10-22 [推广端登录独立回归](promoter/login.md)：PROM-LOGIN-01、03～05 在当前源码接口/构建/隔离范围回归通过，6 项隔离检查与生产构建通过；PROM-LOGIN-02 验证受阻（新实例数据库鉴权失败，运行中 3002 后端仍为旧进程并返回旧 404）。真实账号与视觉交互未验收。

- 2026-10-22 [睡眠评估功能测试](mini-program/assessment.md)：新增 ASMT-01～11，全部待修复（高 4、中 6、低 1）；29 项隔离检查 12 通过、17 失败，6 项真实未登录 HTTP 鉴权通过。后端归属/输入问题在实际处理器配合模拟数据库中复现，未执行真实越权写入；真机未验收。此前 50 项回归结论不覆盖这些新问题。

- 2026-10-22 推广端登录 PROM-LOGIN-01～05 已实现、待回归：[修复记录](promoter/login-fix-01.md)。已加入登录专用限流、统一失败响应、重复提交保护、窄屏适配和已登录分流；生产构建及限流开发自测通过，不替代独立回归。

- 2026-10-22 [推广端登录页面功能测试](promoter/login.md)：发现 PROM-LOGIN-01～04（无失败限流、账号枚举、重复提交、窄屏裁切），分别为 1 项高风险、3 项中风险，均待修复；PROM-LOGIN-05 为低风险待验证。类型检查通过，本地页面及代理接口可达；真实账号、浏览器视觉交互和兼容性验证受阻。

- 2026-10-22 第 9 轮独立回归：[最新记录](2026-10-22-all-defects-regression-09.md)。50 项已登记缺陷在对应模块/模板逻辑/本地资源范围通过，HOME-05～07 限定范围通过；471 项隔离/静态检查与 27 项 HTTP 符合预期。实际视觉、原生交互、真实登录及交易未验收；下方状态为历史。

- 2026-10-22 HOME-05～07 实现完成、待回归：[修复记录](mini-program/home-fix-02.md)。游客档案导航保护、原地重试、加载及空列表状态已实现；61 项相关开发自测通过。视觉验证受阻，独立回归未执行；下方测试失败为历史。

- 2026-10-22 [首页第 2 轮功能测试](mini-program/home-round-02.md)：新增 HOME-05～07（游客档案导航、失败后原地重试、加载/空列表状态），均低风险、待修复；56 项隔离/静态检查 50 通过、6 失败，8 项本地 HTTP 通过。真机未验收；下方旧回归结论不覆盖新增问题。

- 2026-10-22 第 8 轮独立回归：[最新记录](2026-10-22-all-defects-regression-08.md)。47 项已登记缺陷在对应模块/本地资源范围回归通过；445 项隔离检查与 27 项真实 HTTP 检查全部符合预期。HOME-01～04 通过，ENV-01 另记为本地 HTTP 连接范围通过。真机、实际登录和真实交易未验收；下方较早状态保留为历史。

- 2026-10-22 HOME-01～04 已实现、待回归：[修复记录](mini-program/home-fix-01.md)。32 项相关隔离自测与 7 项真实 HTTP 检查通过，开发自测不替代独立回归；真机视觉及导航栈未验收。下方首轮失败保留为历史。

- 2026-10-22 [首页专项测试](mini-program/home.md)：HOME-01～04 待修复（旧响应覆盖、部分失败无提示、重复导航、头像 404）。32 项隔离检查 27 通过、5 失败；首页依赖接口已真实返回成功，7 项 GET 中 3 项头像 404。真机未验收。

- 2026-10-22 ENV-01 本地服务已恢复、待回归：[启动记录](backend-api/local-start-fix-01.md)。现有 MySQL 与当前源码后端已运行，7 项启动 HTTP 自检通过；小程序真机及实际登录未验收。下方受阻状态保留为历史。

- 2026-10-22 ENV-01 恢复受阻：[记录](backend-api/local-start-fix-01.md)。沙箱外已找到 Docker，尝试启动后其 Inference manager 套接字初始化失败；本地 API 尚未恢复，未重置 Docker 或数据库，不标记修复完成。

- 2026-10-22 [小程序数据访问诊断](mini-program/data-access.md)：ENV-01 本地 API 5005 连接被拒绝，端到端验证受阻；前端 3000/3002 可访问不代表数据接口可用。运行时环境覆盖值未读取，不能据此断言正式环境故障；未修改业务代码或启动服务。

- 2026-10-22 第 7 轮独立回归：[最新记录](2026-10-22-all-defects-regression-07.md)。43 项确认缺陷在已登记隔离模块范围内通过，MALL-10 异步恢复原失败场景通过；407 项检查全部通过，18 项 HTTP 受阻。真机、真实存储及真实交易未验收。下方状态保留为历史。

- 2026-10-22 最新开发状态：MALL-10 异步结果恢复修复完成、待回归；44 项相关开发自测通过（含原两个失败断言），不代替独立回归。[修复记录](mini-program/mall-order-fix-05.md)。真机和真实交易未验收，下方失败及其他阶段状态保留为历史。

- 2026-10-22 第 6 轮独立回归：[最新记录](2026-10-22-all-defects-regression-06.md)。43 项确认缺陷中 42 项保持模块通过；MALL-10 回归不通过（持久保护通过，异步结果恢复遗漏）。407 项隔离检查 405 通过、2 失败；18 项 HTTP 受阻，真机及真实交易未验收。下方状态为历史。

- 2026-10-22 最新开发状态：MALL-10 页面重建持久保护已实现、待回归；62 项相关开发自测通过，不代替独立回归。[修复记录](mini-program/mall-order-fix-04.md)。保留本地存储时按账号/商品隔离，未知结果不自动解锁；真机及真实交易未验收。此前回归失败保留为历史。

- 2026-10-22 第 5 轮独立回归：[最新记录](2026-10-22-all-defects-regression-05.md)。43 项确认缺陷中 42 项模块回归通过，MALL-10 回归不通过（页面重建后重复创建）；MALL-11 模块回归通过。400 项隔离检查 399 通过、1 失败；18 项 HTTP 受阻，真实交易及真机未验收。下方状态保留为历史。

- 2026-10-22 最新开发状态：MALL-10、11 修复完成、待回归；26 项相关隔离自测通过，不代替独立回归。[修复记录](mini-program/mall-order-fix-03.md)。MALL-10 为当前结算页不确定结果重试保护；真机及真实交易未验收。下方待修复和失败结论保留为历史。

- 2026-10-22 最新商城测试：[第 3 轮补充](mini-program/mall-order-round-03.md)。新增 MALL-10（创建结果不明确后重复创建请求）、MALL-11（退出/切换账号后旧订单仍调用支付），均为中风险、待修复。94 项隔离检查 90 通过、4 失败；8 项 HTTP 连接被拒绝、验证受阻。此前回归结论不覆盖新增问题，以下记录保留为历史。

- 2026-10-22 第 4 轮独立回归：[最新记录](2026-10-22-all-defects-regression-04.md)。41 项确认缺陷在已登记模块路径回归通过，382 项隔离检查全部通过；18 项 HTTP 受阻，真机/真实支付/数据库并发未验收。下方较早状态及执行结论保留为历史。

- 2026-10-22 最新开发状态：MALL-06～09 已实现、待回归；41 项相关开发自测通过。[修复记录](mini-program/mall-order-fix-02.md)。下方待修复与失败记录为历史，真机交互及实际支付未验证。

- 2026-10-22 最新商城补充测试：[第 2 轮](mini-program/mall-order-round-02.md)。新增 MALL-06～09 待修复；82 项检查中 76 通过、6 失败对应 4 类问题；8 项 HTTP 受阻。此前“37 项已登记缺陷通过”不覆盖本次新增问题。

- 2026-10-22 第 3 轮独立回归：[最新记录](2026-10-22-all-defects-regression-03.md)。37 项确认缺陷（含 BIND-RISK-01）在已复现模块路径回归通过，369 项隔离检查全部通过；18 项 HTTP 受阻，真机/真实数据库并发/资金到账未验收。下方此前状态与执行结果保留为历史。

- 2026-10-22 最新开发状态：BIND-RISK-01 动态两层关系及佣金归属修复完成，待回归；73 项相关开发自测通过。[修复记录](backend-api/two-level-commission-fix-01.md)。下方待修复/待验证及首轮失败记录为历史，真实数据库并发未验收。

- 2026-10-22 最新规则专项：[动态两层分佣](backend-api/two-level-commission.md)。用户已明确后绑定上级应动态计入两层归属；BIND-RISK-01 已确认为高风险缺陷、待修复（B 下单漏计 E 的二级佣金）。23 项隔离检查中 21 通过、2 失败对应同一缺陷；3 项 HTTP 受阻。以下“待验证”及旧回归结论保留为历史。

- 2026-10-22 第 2 轮独立回归：[记录](2026-10-22-all-defects-regression-02.md)。36 项确认缺陷（含 MALL-01～05）在已复现模块路径回归通过；318 项隔离检查中 317 通过，BIND-RISK-01 保持待验证；18 项 HTTP 受阻。视觉及真实支付未验收。下方较早状态为历史，最新状态以本轮报告为准。

- 2026-10-22 最新开发状态：[商城及订单专项](mini-program/mall-order.md) MALL-01～05 实现完成、待回归；25 项开发自测通过，视觉未验证；此前 31 项回归结论不覆盖这些新增问题。

- 2026-10-22 最新独立回归：[全部已登记缺陷回归记录](2026-10-22-all-defects-regression.md)。31 项确认缺陷的已复现模块路径回归通过（含 POC-01～03）；272 项隔离检查中 271 通过、1 项 BIND-RISK-01 保持待验证；12 项 HTTP 受阻，真机未验收。下方先前执行结论为历史，各轮范围以对应报告为准。

按业务端划分，端口仅作为本地访问参考，不作为目录唯一标识。

| 业务端 | 本地端口 / 入口 | 记录目录 |
|---|---|---|
| 微信小程序（重写版） | 微信开发者工具，无网页端口 | [mini-program](mini-program/README.md) |
| 管理后台 | 3000 | [admin](admin/README.md) |
| 推广员门户 | 3002 | [promoter](promoter/README.md) |
| 后端 API | 5005 | [backend-api](backend-api/README.md) |
| UI 设计稿 | 按实际启动配置 | [ui-preview](ui-preview/README.md) |
| PC 患者网站 | 3003 | [patient-web](patient-web/README.md) |

原版 `mp-weixin` 如需测试，应另建报告并标明版本，不混用重写版结论。管理后台的不同角色账号属于同一个端。

## 状态规则

| 状态 | 含义 |
|---|---|
| 待验证 | 风险线索，尚未充分复现或缺少实际环境确认 |
| 待修复 | 已记录可复现问题，尚未修复 |
| 修复中 | 当前正在执行对应修复 |
| 待回归 | 修复实现完成，等待测试角色独立回归 |
| 回归不通过 | 回归仍发现原问题或相关未解决边界问题 |
| 回归通过 | 在明确记录的验证范围内通过，不等于整端验收通过 |
| 验证受阻 | 本轮无法执行验证，必须保留此前状态、阻碍原因及未测项 |

每次任务更新缺陷条目的当前状态、日期、证据和历史表；不得覆盖或删除失败历史。回归后再次复现则重新打开，标为“回归不通过”。报告中的缺陷索引与详情状态必须同步。

修复记录包含改动文件和开发自测范围；测试记录包含现象、预期、实际、风险等级、复现步骤和验证方法。测试记录不写修复方案。

没有执行过的端标“未测试”；模拟验证、真实接口验证、模拟器和真机验证必须分开标注。账号密码、令牌、密钥不写入报告。

## 建档与历史

- 建档日期：2026-10-21（Asia/Shanghai）。
- 初始记录来自本次会话已执行的测试、修复与回归；建档不代表重新执行测试。
- 同日历史按表内顺序排列，不虚构精确执行时间。
- 当前报告：[小程序登录](mini-program/login.md)。
- 新模块使用 [报告模板](TEMPLATE.md)。

- 2026-10-28 [PC 剩余 30 个页面对照小程序实现](patient-web/pending-pages-parity-2026-10-28.md)：120 项开发检查、143 项浏览器检查及构建通过；待回归，全部仍待用户确认。

- 2026-10-28 [评估记录评分描述补齐](patient-web/assessment-description-2026-10-28.md)：展示小程序接口建议，补 ESS 分数解读；开发自测完成，待回归、待用户确认。

- 2026-10-28 [睡眠报告双列布局与小程序遗漏补齐](patient-web/sleep-report-parity-2026-10-28.md)：开发自测完成，待回归、待用户确认。

- 2026-10-28 [PC 全站输入提示]( patient-web/input-hints-2026-10-28.md )：123 项既有检查、74 项浏览器检查及构建通过；待回归，页面确认状态不变。

- 2026-10-28 [PC 直播功能隐藏](patient-web/live-hidden-2026-10-28.md)：入口/页面移除、旧链接转社区，开发自测完成，待回归；两页退出验收队列。

- 2026-10-28 [确认订单改弹窗](patient-web/checkout-dialog-2026-10-28.md)：商品详情直接弹窗确认，兼容旧链接；24 项浏览器/接口检查及构建通过，待回归、待用户确认。

- 2026-10-28 [订单详情布局优化](patient-web/order-detail-layout-2026-10-28.md)：状态进度、详情与金额双列、窄屏适配；121 项自动化及32 项浏览器/接口检查通过，待回归、待用户验收。

- 2026-10-29 [PC商品图片规格统一](patient-web/product-images-2026-10-29.md)：商品图统一正方形及完整展示，无图/失败占位不变形；42项专项检查和构建通过，待回归。

- 2026-10-29 [PC推广与优惠券页面移除](patient-web/promotion-coupons-removed-2026-10-29.md)：移除六个页面及入口，旧链接转个人中心；113项自动化、20项专项检查及构建通过，待回归。

- 2026-10-29 [剩余九个账户与服务页面优化](patient-web/account-pages-2026-10-29.md)：参考小程序优化分区、按钮、字号、表单和窄屏适配；113项自动化、71项专项检查及构建通过，待回归、待用户确认。

- 2026-10-29 [PC 接口、业务与用户文案检查](patient-web/api-business-copy-2026-10-29.md)：修复日期、上传异常、分享竞态、重复提交保护及内部文案；119 项自动化、275 项浏览器检查与构建通过，待回归。

- 2026-10-29 [PC 接口、业务与文案回归](patient-web/api-business-regression-2026-10-29.md)：119 项自动化、3 项超时/取消、310 项浏览器检查与构建通过；上一轮七类问题在已覆盖范围回归通过，页面验收状态不变。

- 2026-10-29 [官方帖子头像统一](official-post-avatar-2026-10-29.md)：两端列表及详情固定品牌头像，专项自测及PC构建通过，待回归。

- [PC社区和商城后台分类](patient-web/managed-categories-2026-10-29.md)：社区接入分类管理，商城动态分类核对，自测通过，待回归。

- [PC 页脚 ICP 备案号](patient-web/icp-footer-2026-10-29.md)：依据用户截图及广东悬挂规则填入主体备案号；构建、两种宽度显示自测通过，待回归。

- 2026-11-06 [通知列表WXML编译修复](mini-program/notification-wxml-fix-2026-11-06.md)：待回归；修复表达式HTML实体转义错误，6个相关模板经微信wcc编译通过，模拟器/真机未执行。

- 2026-11-06 [本地启动图片路径修复](patient-web/local-start-assets-2026-11-06.md)：待回归；资源准备及三端HTTP/代理检查通过。

- 2026-11-06 [排队分诊叫号对齐工作台](admin/queue-call-unification-2026-11-06.md)：待回归；仅调整分诊，5项逻辑对照及两页浏览器预览通过。

- 2026-11-06 [结束就诊按钮及完成状态](admin/consultation-completion-2026-11-06.md)：待回归；5项实际API及按钮悬停预览、类型检查通过，结束看诊归入已完成。

- [预约详情空内容精简](admin/appointment-detail-empty-2026-11-06.md)：待回归，两种页面预览通过。

- 2026-11-06 [预约流程时间复核](admin/appointment-visit-timeline-2026-11-06.md)：待回归；时间写入核对及订单/随访误改修正，6 项真实接口开发自测通过。

- 2026-11-07 [本地项目启动](backend-api/local-start-2026-11-07.md)：四个服务启动，7项可达性自检通过，业务待回归。
