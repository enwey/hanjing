import { writeNotification, notifyBusiness } from './notification-center.js';
import { query, transaction } from './db.js';

export function businessError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export async function getDistributionFeatureConfig(conn = null) {
  const sql = `SELECT key_name, key_value FROM system_settings
    WHERE key_name IN ('distribution_settle_days','enable_distribution','min_withdraw','withdraw_fee_rate')`;
  const rows = conn ? (await conn.execute(sql))[0] : await query(sql);
  const values = Object.fromEntries(rows.map(row => [row.key_name, row.key_value]));
  if (['distribution_settle_days', 'enable_distribution', 'min_withdraw', 'withdraw_fee_rate'].some(key => values[key] == null || String(values[key]).trim() === '')) {
    throw businessError('请先配置结算天数、分销开关、最低提现金额和手续费率', 503);
  }
  const settleDays = Number(values.distribution_settle_days);
  const minWithdrawAmount = Math.round(Number(values.min_withdraw) * 100);
  const rate = Number(values.withdraw_fee_rate);
  if (!Number.isSafeInteger(settleDays) || settleDays < 0 ||
      !Number.isSafeInteger(minWithdrawAmount) || minWithdrawAmount <= 0 ||
      !Number.isFinite(rate) || rate < 0 || rate >= 100 ||
      !['true', 'false'].includes(String(values.enable_distribution))) {
    throw businessError('分销财务配置无效，请联系运营人员', 503);
  }
  return { settleDays, minWithdrawAmount, enableDistribution: String(values.enable_distribution) === 'true',
    withdrawFeeRates: { wechat: 0, bank: rate / 100 }, eligibleLevels: ['gold', 'diamond'] };
}

export function withdrawStatus(status) {
  if (['success', 'completed', 'paid'].includes(status)) return 'paid';
  if (['failed', 'rejected'].includes(status)) return 'rejected';
  return status;
}

export function publicWithdrawAccount(value) {
  let account;
  try { account = typeof value === 'string' ? JSON.parse(value) : value; } catch { return { label: value }; }
  if (!account || typeof account !== 'object') return {};
  const { accountNoEncrypted, ...visible } = account;
  return visible;
}

export async function readCommissionLedger(conn, promoterId, userId) {
  const [[commission]] = await conn.execute(
    `SELECT COALESCE(SUM(CASE WHEN status != 'refunded' THEN commission_amount ELSE 0 END),0) total,
      COALESCE(SUM(CASE WHEN status = 'settled' THEN commission_amount ELSE 0 END),0) settled,
      COALESCE(SUM(CASE WHEN status = 'pending' THEN commission_amount ELSE 0 END),0) frozen
     FROM distribution_orders WHERE distributor_id = ?`, [promoterId]);
  const [[withdrawal]] = await conn.execute(
    `SELECT COALESCE(SUM(CASE WHEN status IN ('success','completed','paid') THEN amount ELSE 0 END),0) paid,
      COALESCE(SUM(CASE WHEN status IN ('pending','approved') THEN amount ELSE 0 END),0) reserved
     FROM withdraw_records WHERE distributor_id = ? OR (distributor_id IS NULL AND user_id = ?)`, [promoterId,userId]);
  return {
    total: Number(commission.total), frozen: Number(commission.frozen),
    withdrawn: Number(withdrawal.paid), reserved: Number(withdrawal.reserved),
    available: Number(commission.settled) - Number(withdrawal.paid) - Number(withdrawal.reserved)
  };
}

export async function settleCommissions(userId = null, distributorId = null) {
  const config = await getDistributionFeatureConfig();
  if (!config.enableDistribution) return 0;
  const configuredDays = config.settleDays;
  const promoters = await query(
    'SELECT id, user_id FROM distributors WHERE (? IS NULL OR user_id = ?) AND (? IS NULL OR id=?) ORDER BY id',
    [userId, userId,distributorId,distributorId]
  );
  let settled = 0;
  for (const promoter of promoters) {
    settled += await transaction(async (conn) => {
      // All entry points use the same locking read, so each commission is credited once.
      const [rows] = await conn.execute(
        `SELECT d.id, d.commission_amount FROM distribution_orders d
         JOIN orders o ON o.id = d.order_id
         WHERE d.distributor_id = ? AND d.status = 'pending' AND o.status = 'completed'
           AND o.pay_at IS NOT NULL AND o.pay_amount > 0
           AND d.commission_amount >= 0 AND d.commission_amount <= o.pay_amount
           AND (d.lock_until <= CURRENT_TIMESTAMP OR
             (d.lock_until IS NULL AND o.updated_at <= DATE_SUB(NOW(), INTERVAL ? DAY)))
         ORDER BY d.id FOR UPDATE`, [promoter.id, configuredDays]
      );
      if (!rows.length) return 0;
      let total = 0;
      for (const row of rows) {
        const [result] = await conn.execute(
          "UPDATE distribution_orders SET status = 'settled', settled_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
          [row.id]
        );
        if (result.affectedRows === 1) total += Number(row.commission_amount);
      }
      await conn.execute('UPDATE distributors SET available_commission = available_commission + ? WHERE id = ?', [total, promoter.id]);
      if (promoter.user_id) await writeNotification(conn, {userId:promoter.user_id, title:'佣金已结算', content:`推广佣金 ¥${(total / 100).toFixed(2)} 已转为可提现余额。`, type:"promo", businessType:"commission", businessId:promoter.id, onceKey:rows.map(r=>r.id).join(',')});
      return total;
    });
  }
  return settled;
}

export async function reviewWithdrawal(id, approve, remark, wechatReview = {}) {
  return transaction(async (conn) => {
    const [[record]] = await conn.execute('SELECT * FROM withdraw_records WHERE id = ? FOR UPDATE', [id]);
    if (!record || record.status !== 'pending') throw businessError('提现记录不存在或已审核', 409);
    const [[transfer]] = await conn.execute(
      'SELECT state FROM wechat_withdraw_transfers WHERE withdraw_id=? FOR UPDATE', [id]
    );
    if (transfer) {
      if (wechatReview.scope) {
        const { sql, params } = wechatReview.scope;
        const [[visible]] = await conn.execute(`SELECT w.id FROM withdraw_records w WHERE w.id=? AND ${sql}`, [id, ...params]);
        if (!visible) throw businessError('提现记录不存在', 404);
      }
      if (approve && !wechatReview.canPay) throw businessError('审核微信零钱提现需要打款权限', 403);
      if (transfer.state !== 'awaiting_review') throw businessError('提现记录已处理', 409);
      if (approve) {
        await conn.execute("UPDATE wechat_withdraw_transfers SET state='queued', next_attempt_at=NOW(3) WHERE withdraw_id=?", [id]);
      } else {
        await conn.execute("UPDATE wechat_withdraw_transfers SET state='rejected', real_name_encrypted=NULL WHERE withdraw_id=?", [id]);
      }
    }
    await conn.execute(
      `UPDATE withdraw_records SET status = ?, remark = ?, reviewed_at = CURRENT_TIMESTAMP,
       completed_at = NULL WHERE id = ?`, [approve ? 'approved' : 'failed', remark, id]
    );
    if (!approve) {
      await conn.execute(`UPDATE distributors SET available_commission = available_commission + ? WHERE ${record.distributor_id?'id':'user_id'} = ?`, [record.amount, record.distributor_id||record.user_id]);
    }
    if(record.user_id) await writeNotification(conn, {userId:record.user_id, title:approve ? '提现审核通过' : '提现申请已驳回', content:approve ? (transfer ? '提现审核通过，系统将转入微信零钱。' : '提现审核通过，等待实际打款。') : `提现已驳回，¥${(record.amount / 100).toFixed(2)} 已退回余额。${remark}`, type:"promo", businessType:"withdraw", businessId:record.id});
    return { ...record, wechatPayout: Boolean(transfer) };
  });
}

export async function confirmWithdrawalPaid(id, reference) {
  const receipt = String(reference || '').trim();
  if (receipt.length < 6 || receipt.length > 120) throw businessError('请填写真实银行转账流水号（6-120字符）');
  return transaction(async (conn) => {
    const [[record]] = await conn.execute('SELECT * FROM withdraw_records WHERE id = ? FOR UPDATE', [id]);
    if (!record || record.status !== 'approved') throw businessError('只有审核通过且尚未打款的记录可以确认', 409);
    let account;
    try { account = JSON.parse(record.account_info); } catch {}
    if (!['bank', 'manual'].includes(account?.method)) throw businessError('此处仅可登记实际完成的银行转账或手动打款', 503);
    await conn.execute(
      "UPDATE withdraw_records SET status = 'paid', payout_reference = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?",
      [receipt, id]
    );
    await conn.execute(`UPDATE distributors SET withdrawn_amount = withdrawn_amount + ? WHERE ${record.distributor_id?'id':'user_id'} = ?`, [record.amount, record.distributor_id||record.user_id]);
    if(record.user_id) await writeNotification(conn, {userId:record.user_id, title:'提现已打款', content:`银行转账已登记，登记打款金额 ¥${(record.actual_amount / 100).toFixed(2)}。`, type:"promo", businessType:"withdraw", businessId:record.id});
    return record;
  });
}
