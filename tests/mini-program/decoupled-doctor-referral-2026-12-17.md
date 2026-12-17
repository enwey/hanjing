# 推广医生与小程序推广员解耦逻辑专项测试报告（2026-12-17）

- **测试范围**：`users.bound_promoter_id` 独立存储后台推广医生关系、`distribution_relationships` 独立存储小程序推广员关系后的全链路及跨模块边界测试。
- **测试结论**：核心正向流程（解耦绑定、预约自动带出、商城/非分佣商品拦截、先后顺序互斥）在已有基础测试中通过；但本次边界与跨模块专项测试共发现 **6 个业务缺陷** 及 **1 项既有测试套件过期失败**。
- **状态**：待回归（已完成 6 项业务缺陷修复与开发自测，待独立回归）

## 一、隔离真实 MySQL 边界与生命周期测试（6 项）

测试脚本（临时）：`decoupled_referral_bughunt.mjs`（独立临时库 `hanjing_bughunt_*`）

| 用例 | 场景 | 实测结果 | 判定 |
|---|---|---|---|
| Case 1a | 患者 `users.bound_promoter_id` 绑定已停用医生 C（203）后，小程序端调用 `POST /api/v1/distribution/bind` 绑定小程序邀请码 | 返回 `200`，`data.status = "already_bound"`，仍拦截绑定 | **Bug** |
| Case 1b | 上述患者扫描活跃医生 B（202）推广码创建预约并收银成单 | 预约 `referral_promoter_id = 202` 且收银返回 `200`，但 `users.bound_promoter_id` 仍为停用的 `203` | **Bug** |
| Case 2 | 患者同时绑定小程序推广员 M（301）与后台医生 A（201），购买商品（`backend_rate_x = 95%`、`commission_rate_level1 = 10%`，合计 `105%`）并收银结账 | `POST /api/admin/orders` 返回 `409 订单佣金配置超过实付金额`，阻断收银结账 | **Bug** |
| Case 3 | 门店店长（`store_id = 1`）调用 `readScopedPromoters` 查看仅有 `bound_promoter_id` 绑定本店患者、尚未产生佣金订单且非本账号创建的医生 D（204） | `seesDocD = false`（仅返回本账号创建的医生 A），门店店长无法看到该医生 | **Bug** |
| Case 4a | 查看无微信账号的线下建档患者详情（`patients.user_id IS NULL`）`GET /api/admin/patients/102` | 返回 `404 {"code":404,"message":"患者不存在"}` | **Bug** |
| Case 4b | 为无微信账号患者调用 `POST /api/admin/patients/102/bind-promoter` | 返回 `400 患者尚未关联小程序账号` | 已知限制（依赖微信 `users` 记录） |
| Case 5 | 通过 [temporary-runtime-cleanup/index.js](../../hanjing-clinic-backend/temporary-runtime-cleanup/index.js) `runCleanupPlan(['promoters'], true)` 清理「推广员账号与绑定关系」后，检查 `users.bound_promoter_id` 及重新绑定小程序邀请码 | `distributors` 已删除（`dist201Exists=false`），但 `u12.bound_promoter_id` 仍残留 `204`，且后续绑定小程序邀请码被误判为 `already_bound` | **Bug** |

## 二、代码审查与既有回归套件补充发现

1. **双微信同手机号合并账号遗漏 `bound_promoter_id`**：[routes/client.js](../../hanjing-clinic-backend/routes/client.js#L850-L859) `mergeUserAccountIntoExistingUser` 合并账号时迁移了 `distribution_relationships`，但 `UPDATE users` 未迁移 `sourceUser.bound_promoter_id`，随后 `DELETE FROM users WHERE id = ?` 会导致源账号绑定的推广医生静默丢失。
2. **既有集成测试过期**：运行 `node --test hanjing-clinic-backend/tests/backend-promoters.integration.test.js` 结果为 **5 通过 / 8 失败**（其中第 67、77、95、110 行仍按旧耦合逻辑断言 `distribution_relationships.parent_distributor_id = 1` 及同预约后续订单按 `tier` 计佣）。

## 三、修复记录与开发自测结果（2026-12-17）

1. **无微信账号患者详情 404**：[routes/admin.js](../../hanjing-clinic-backend/routes/admin.js#L2860) 将 `JOIN users u ON p.user_id = u.id` 改为 `LEFT JOIN users u ON p.user_id = u.id`。
2. **数据清理残留 `users.bound_promoter_id`**：[temporary-runtime-cleanup/index.js](../../hanjing-clinic-backend/temporary-runtime-cleanup/index.js#L35-L141) 将 `users.bound_promoter_id -> distributors` 纳入清理边与 `nullOnly`，清理 `promoters` 分组时自动将 `users.bound_promoter_id` 置空。
3. **双绑定费率叠加超 100% 校验**：[product-validation.js](../../hanjing-clinic-backend/product-validation.js#L14) 改为校验 `Math.max(backend_rate_x, backend_rate_y) + commission_rate_level1 + commission_rate_level2 <= 100`。
4. **已停用医生不再阻断绑定与更新**：[routes/client.js](../../hanjing-clinic-backend/routes/client.js#L7762-L7771) 与 [backend-referrals.js](../../hanjing-clinic-backend/backend-referrals.js#L111-L138) 仅在 `bound_promoter_id` 对应推广员仍为 `source_type = 'backend'` 且 `status = 'active'` 时拦截小程序绑定并锁定原推广医生；停用后允许小程序绑定或扫新活跃医生更新 `bound_promoter_id`。
5. **门店权限范围补齐 `users.bound_promoter_id`**：[distribution-read-scope.js](../../hanjing-clinic-backend/distribution-read-scope.js#L12-L17) `promoterReadScope` 增加 `EXISTS (SELECT 1 FROM users scope_bound_user WHERE scope_bound_user.bound_promoter_id = ... AND ...)`。
6. **双微信合号保留 `bound_promoter_id`**：[routes/client.js](../../hanjing-clinic-backend/routes/client.js#L850-L859) `mergeUserAccountIntoExistingUser` 更新目标用户时增加 `bound_promoter_id = COALESCE(bound_promoter_id, ?)`。

- **开发自测**：
  - `node --check` 全部 6 个修改文件通过。
  - 隔离真实 MySQL 边界复测脚本（`decoupled_referral_bughunt.mjs`）：Case 1a、Case 1b、Case 2、Case 3、Case 4a、Case 5 均通过（6/6 `OK`；Case 4b 为无微信账号患者无法绑定推广医生的预期限制 `400`）。
  - 隔离真实 MySQL 全链路解耦 E2E（`full_referral_e2e_audit.mjs`）：14/14 `PASS`。
  - `node --test hanjing-clinic-backend/tests/distribution.integration.test.js`：18/18 通过。
  - 注：`hanjing-clinic-backend/tests/backend-promoters.integration.test.js` 仍含旧耦合逻辑断言，待同步更新后纳入回归；管理后台与真机端待独立回归。

## 四、第二轮深度场景补充测试（2026-12-17）

测试脚本（临时）：`decoupled_referral_bughunt_r2.mjs`（独立临时库 `hanjing_bughunt_r2_*`）

| 用例 | 场景 | 实测结果 | 判定 |
|---|---|---|---|
| Test 1 | 运营后台 `POST /api/admin/appointments` 为已绑定医生 A（201）的患者新建预约 | `status=200`，`appointments.referral_promoter_id = 201` 自动关联 | **通过** |
| Test 2 | 预约详情 `GET /api/admin/appointments/:id`（患者同时绑定医生 A + 小程序 M） | `referral_doctor_name = "医生A"`，`referral_promoter_name = "小程序推广员M"`，双角色独立显示 | **通过** |
| Test 4a / 4b | 同一预约下连续创建第 1 笔与第 2 笔线下收银订单 | 第 1 笔医生 A 得 `2000` 分（`referral_new`）且小程序 M 得 `1500` 分（`tier`）；第 2 笔医生 A 得 **0** 分（`promoter_conversions` 按 `appointment_id` 唯一防重），小程序 M 仍得 `1500` 分 | **规则待确认**（同预约仅首笔算医生佣金） |
| Test 5 | 首单全额退款（`offline-refund`）后，患者再次预约下单 | `refundStatus=200`；新预约订单按 `referral_new`（`20% = 2000` 分）重新计佣 | **通过** |
| Test 6a / 6b | 后台将患者 U10 从医生 A（201）改绑为医生 B（202） | `distribution_relationships` 中小程序上级 M（`parent_user_id=20`）完整保留；推广后台 `teamCount` 与 `/api/promoter/team` 同步切换（医生 A 剩 `[11]`，医生 B 为 `[10]`） | **通过** |
| Test 7 | 后台传 `{ promoter_id: null }` 尝试解除已绑定的推广医生 | 返回 `400 请选择推广人`，当前仅支持改绑为另一位医生，不支持直接清空解绑 | **功能限制/待确认** |

## 五、补充实现：患者详情支持「无推广医生（解除绑定）」（2026-12-17）

- **后端**（[routes/admin.js](../../hanjing-clinic-backend/routes/admin.js#L7865-L7949)）：`POST /api/admin/patients/:id/bind-promoter` 支持 `promoter_id: null / 'none'`（或 `clear: true`），清空 `users.bound_promoter_id = NULL` 并保留原有小程序上下级 `distribution_relationships`。
- **前端**（[patient/detail.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/patient/detail.vue#L855-L895)）：推广医生下拉列表首项增加 `无推广医生（解除绑定）`，选择并保存后提交 `{ promoter_id: null }`。
- **自测**：`node --check` 通过；隔离真实 MySQL `Test 7` 验证 `promoter_id: null` 返回 `200 已解除推广医生绑定`、`users.bound_promoter_id = null` 且原小程序上级 `distribution_relationships` 保留（`miniRelCount = 1`）。

## 六、补充实现：同一预约第二阶段仅允许一笔有效收银单（2026-12-17）

- **后端**（[routes/admin.js](../../hanjing-clinic-backend/routes/admin.js#L1255-L1258) 与 [#L8042-L8056](../../hanjing-clinic-backend/routes/admin.js#L8042-L8056)）：
  - `GET /api/admin/appointments` 与 `GET /api/admin/appointments/:id` 返回 `cashier_order_id`、`cashier_order_no`、`cashier_order_status`（排除 `cancelled` 与 `refunded`）。
  - `POST /api/admin/orders` 在锁定预约事务内检查 `orders` 表中该 `appointment_id` 是否已存在有效或 `pending` 待支付订单；若存在，直接拦截返回 `409` 提示「该预约已有一笔待支付的收银订单…」或「该预约已开具收银订单，同一预约不能重复开单」。
- **前端**：
  - [checkoutProducts.ts](../../hanjing-clinic-管理后台源码-20260607/src/utils/checkoutProducts.ts#L23-L29)：所有开单入口打开弹窗前实时校验 `appointment.cashier_order_id`，存在 `pending` 或已开单记录时直接阻断弹窗并提示。
  - [emr.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/appointment/emr.vue#L988-L995)、[workbench.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/appointment/workbench.vue#L1064-L1066)、[queue.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/appointment/queue.vue#L988-L990)：根据 `cashier_order_id` / `cashier_order_status` 禁用开单按钮并展示「已有待支付订单」或「已开单 / 已开单收银」。
- **自测**：`node --check` 通过；隔离真实 MySQL `Test 4a / 4b / 4c` 全通过（已开单与 `pending` 待支付均返回 `409` 拦截，且详情接口返回 `cashier_order_id` / `cashier_order_status`）。

## 七、后台推广员二维码、小程序邀请码、绑定与分佣全量复测（2026-12-17）

测试脚本（临时）：`qr_bind_commission_audit.mjs`（独立临时库 `hanjing_qraudit_*`），结果 **13/13 全部通过（0 失败）**：

- **后台推广员二维码（1.1 ~ 1.4）**：创建后台推广员自动生成 `BP...` 26 位推广码；获取二维码接口返回 `code` 与 `data:image/png;base64,...`；后台 `BP...` 推广码禁止直接走 `/api/v1/distribution/bind` 绑定小程序上下级（返回 `400`）；已停用医生禁止获取二维码（`404`）且扫码预约提示失效（`400`）。
- **小程序邀请码扫描逻辑（2.1 ~ 2.2）**：开通分销生成 `HJ...` 邀请码；自绑返回 `ignored_self`、循环绑定拦截 `400`、二级链 `A -> B -> C` 正确生成 `level = 1 / 2`、已绑定后再扫其他邀请码返回 `already_bound` 不篡改关系。
- **解耦绑定与先后顺序（3.1 ~ 3.3）**：先扫医生 D1 预约成单后永久绑定 `bound_promoter_id`，随后拦截小程序邀请码（`already_bound`）；原绑定医生停用后允许绑定小程序邀请码；已有小程序上级 A 的患者再绑医生 D1 后保留 A，且 `/api/v1/distribution/team` 正确返回 `superior = 用户A`（不计入 `total` 与 `teamCount`）。
- **分佣逻辑（4.1 ~ 4.4）**：双绑定患者预约开单时，小程序上级得 `15% tier` 且医生得 `20% referral_new`；绑定医生的患者商城直接下单，医生得 `0` 佣金；复购预约开单医生得 `8% referral_existing`，同预约第二笔开单返回 `409` 拦截；小程序二级分销 `A -> B -> C` 商城下单，B 得 `15%` 一级、A 得 `5%` 二级。
