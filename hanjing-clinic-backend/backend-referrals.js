import { getDistributionFeatureConfig, businessError } from './distribution-ledger.js';

export async function attachAppointmentReferral(conn, appointmentId, code) {
  if (!code) return;
  const cleanCode = typeof code === 'string' ? code.trim() : '';
  if (!cleanCode || !/^BP[a-f0-9]{24}$/i.test(cleanCode)) throw Object.assign(businessError('推广码无效，请重新提交预约或重新扫码'),{referralInvalid:true});
  const [[row]] = await conn.execute(`
    SELECT d.id AS distributor_id FROM distributors d
    LEFT JOIN promoter_codes c ON c.distributor_id = d.id AND c.active = 1
    WHERE (c.code = ? OR d.invite_code = ?)
      AND d.source_type = 'backend'
      AND d.status = 'active'
    LIMIT 1
  `, [cleanCode, cleanCode]);
  if (!row) throw Object.assign(businessError('推广码已失效，请重新提交预约或重新扫码'),{referralInvalid:true});
  await conn.execute('UPDATE appointments SET referral_promoter_id=?,referral_code=? WHERE id=?', [row.distributor_id,cleanCode,appointmentId]);
}

export async function attachBoundBackendReferral(conn, appointmentId, userId) {
  if (!appointmentId || !userId) return false;
  let [[bound]] = await conn.execute(
    `SELECT d.id AS distributor_id, d.invite_code
     FROM users u
     JOIN distributors d ON d.id = u.bound_promoter_id
     WHERE u.id = ? AND u.bound_promoter_id IS NOT NULL
       AND d.source_type = 'backend' AND d.status = 'active'
     LIMIT 1`,
    [userId]
  );
  if (!bound) {
    [[bound]] = await conn.execute(
      `SELECT d.id AS distributor_id, d.invite_code
       FROM distribution_relationships dr
       JOIN distributors d ON d.id = dr.parent_distributor_id
       WHERE dr.child_user_id = ? AND dr.level = 1
         AND dr.parent_distributor_id IS NOT NULL
         AND d.source_type = 'backend' AND d.status = 'active'
       LIMIT 1`,
      [userId]
    );
  }
  if (bound) {
    await conn.execute(
      'UPDATE appointments SET referral_promoter_id = ?, referral_code = COALESCE(referral_code, ?) WHERE id = ? AND referral_promoter_id IS NULL',
      [bound.distributor_id, bound.invite_code || null, appointmentId]
    );
  }
  const [[miniBound]] = await conn.execute(
    `SELECT dr.parent_user_id
     FROM distribution_relationships dr
     WHERE dr.child_user_id = ? AND dr.level = 1
       AND dr.parent_user_id IS NOT NULL
       AND dr.parent_distributor_id IS NULL
     LIMIT 1`,
    [userId]
  );
  if (miniBound && miniBound.parent_user_id) {
    await conn.execute(
      'UPDATE appointments SET referral_user_id = ? WHERE id = ? AND referral_user_id IS NULL',
      [miniBound.parent_user_id, appointmentId]
    );
  }
  return Boolean(bound);
}

export async function snapshotReferralOrder(conn, orderId, appointmentId = null) {
  // Snapshot at order creation, never read live product rates on payment retries.
  await conn.execute(`UPDATE order_items oi JOIN products p ON p.id=oi.product_id
    SET oi.backend_referral_enabled_snapshot=p.backend_referral_enabled,
        oi.backend_rate_x_snapshot=p.backend_rate_x, oi.backend_rate_y_snapshot=p.backend_rate_y
    WHERE oi.order_id=?`,[orderId]);
  if (appointmentId) await conn.execute(`UPDATE orders o JOIN appointments a ON a.id=o.appointment_id
    SET o.referral_promoter_id=a.referral_promoter_id WHERE o.id=? AND a.id=?`,[orderId,appointmentId]);
}

// Called under the order payment transaction. Lock the buyer even without an edge.
export async function createReferralCommissions(conn, order, userId) {
  if (!userId) return;
  await conn.execute('SELECT id FROM users WHERE id=? FOR UPDATE',[userId]);
  const [[saved]] = await conn.execute('SELECT * FROM orders WHERE id=? FOR UPDATE',[order.id]);
  if (!saved || !saved.pay_at || Number(saved.pay_amount)<=0 || saved.distribution_processed) return;
  const [items]=await conn.execute('SELECT * FROM order_items WHERE order_id=? ORDER BY id',[order.id]);
  const [[direct]]=await conn.execute('SELECT * FROM distribution_relationships WHERE child_user_id=? AND level=1 FOR UPDATE',[userId]);
  const [[buyer]]=await conn.execute('SELECT nickname, bound_promoter_id FROM users WHERE id=?',[userId]);
  const eligible=items.some(i=>Number(i.backend_referral_enabled_snapshot)===1);
  if ((!direct && !buyer?.bound_promoter_id && !(saved.referral_promoter_id && eligible)) ||
      !items.some(i=>Number(i.is_distribution_snapshot)===1 || Number(i.backend_referral_enabled_snapshot)===1)) {
    await conn.execute('UPDATE orders SET distribution_processed=1 WHERE id=?',[order.id]);
    return;
  }
  const config=await getDistributionFeatureConfig(conn);
  if (!config.enableDistribution) {
    await conn.execute('UPDATE orders SET distribution_processed=1 WHERE id=?',[order.id]);
    return;
  }
  const lineTotals = items.map(item => BigInt(item.price) * BigInt(item.quantity ?? 0));
  const gross = lineTotals.reduce((sum, total) => sum + total, 0n);
  const payAmount = BigInt(saved.pay_amount);
  const paid = payAmount < gross ? payAmount : gross;
  // Keep weighted amounts exact before assigning the remaining cents by line order.
  const weights = lineTotals.map(total => paid * total);
  const bases = weights.map(weight => gross ? weight / gross : 0n);
  let remainder = paid - bases.reduce((sum, base) => sum + base, 0n);
  const rank = weights.map((weight, index) => ({index, remainder: gross ? weight % gross : 0n}));
  rank.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const {index} of rank) {
    if (remainder <= 0n) break;
    bases[index]++;
    remainder--;
  }
  const hasAppointment = Boolean(saved.appointment_id);
  let activeBoundDistributorId = null;
  if (buyer?.bound_promoter_id) {
    const [[activeBoundRow]] = await conn.execute("SELECT id FROM distributors WHERE id=? AND source_type='backend' AND status='active' LIMIT 1", [buyer.bound_promoter_id]);
    if (activeBoundRow) activeBoundDistributorId = activeBoundRow.id;
  }
  const boundDistributorId = activeBoundDistributorId || direct?.parent_distributor_id || null;
  let referrer = null;
  if (hasAppointment) {
    [[referrer]] = await conn.execute("SELECT * FROM distributors WHERE id=? AND source_type='backend' AND status='active'", [saved.referral_promoter_id || 0]);
    if (!referrer && boundDistributorId) {
      [[referrer]] = await conn.execute("SELECT * FROM distributors WHERE id=? AND source_type='backend' AND status='active'", [boundDistributorId]);
    }
  }
  let mode=null,first=direct;
  const [[converted]]=await conn.execute('SELECT order_id FROM promoter_conversions WHERE appointment_id=?',[saved.appointment_id||0]);
  if(referrer && eligible && !converted) {
    const isSameBoundPromoter = Boolean(boundDistributorId) && Number(boundDistributorId) === Number(referrer.id);
    let hasPriorPaidOrder = false;
    if (isSameBoundPromoter) {
      const [[prior]] = await conn.execute(
        `SELECT c.id FROM distribution_orders c JOIN orders o ON o.id = c.order_id
         WHERE o.user_id = ? AND c.distributor_id = ? AND c.status != 'refunded' LIMIT 1`,
        [userId, referrer.id]
      );
      hasPriorPaidOrder = !!prior;
    }
    mode = ((!direct && !activeBoundDistributorId) || (isSameBoundPromoter && !hasPriorPaidOrder)) ? 'new' : 'existing';
    if(saved.appointment_id) await conn.execute('INSERT INTO promoter_conversions(appointment_id,order_id,distributor_id,mode) VALUES(?,?,?,?)',[saved.appointment_id,saved.id,referrer.id,mode]);
    if(!activeBoundDistributorId && !direct?.parent_distributor_id) {
      await conn.execute('UPDATE users SET bound_promoter_id = ? WHERE id = ?', [referrer.id, userId]);
    }
  }
  const resolve=async edge=>{
    if(!edge)return null;
    const [[p]]=await conn.execute(`SELECT * FROM distributors WHERE ${edge.parent_distributor_id?'id':'user_id'}=? AND status='active'`,[edge.parent_distributor_id || edge.parent_user_id]);
    return p;
  };
  const l1=await resolve(first);
  const [[second]]=await conn.execute('SELECT * FROM distribution_relationships WHERE child_user_id=? AND level=2 FOR UPDATE',[userId]);
  const l2Raw=await resolve(second);
  const l2=l2Raw&&Number(l2Raw.id)!==Number(l1?.id)&&Number(l2Raw.user_id||0)!==Number(userId)?l2Raw:null;
  const grants=new Map();
  function grant(p,level,kind,index,rate) {
    if(!p||rate<=0||bases[index]<=0)return;
    const amount=Number(bases[index]*BigInt(Math.round(rate*100))/10000n);
    if(!amount)return;
    const key=p.id+':'+level;
    if(!grants.has(key))grants.set(key,{p,level,kind,amount:0,lines:[]});
    const g=grants.get(key);g.amount+=amount;g.lines.push({itemId:items[index].id,paidAmount:Number(bases[index]),rate,amount});
  }
  items.forEach((item,k)=>{
    const isReferral=!!mode && Number(item.backend_referral_enabled_snapshot)===1;
    if(isReferral) grant(referrer,mode==='new'?3:4,mode==='new'?'referral_new':'referral_existing',k,Number(mode==='new'?item.backend_rate_x_snapshot:item.backend_rate_y_snapshot));
    if(Number(item.is_distribution_snapshot)===1) {
      if(l1&&l1.source_type!=='backend'&&!(isReferral&&Number(l1.id)===Number(referrer?.id)))grant(l1,1,'tier',k,Number(item.commission_rate_level1_snapshot ?? item.commission_rate_snapshot));
      if(l2&&l2.source_type!=='backend'&&!(isReferral&&Number(l2.id)===Number(referrer?.id)))grant(l2,2,'tier',k,Number(item.commission_rate_level2_snapshot || 0));
    }
  });
  if([...grants.values()].reduce((sum,g)=>sum+g.amount,0)>paid)throw businessError('订单佣金配置超过实付金额',409);
  for(const g of grants.values()) {
    const [[existing]]=await conn.execute('SELECT id FROM distribution_orders WHERE order_id=? AND distributor_id=? AND commission_level=?',[order.id,g.p.id,g.level]);
    if(existing)continue;
    await conn.execute(`INSERT INTO distribution_orders(order_id,distributor_id,buyer_name,order_amount,commission_amount,commission_level,status,commission_kind,calculation_snapshot)
      VALUES(?,?,?,?,?,?,'pending',?,?)`,[order.id,g.p.id,buyer?.nickname||'微信用户',Number(paid),g.amount,g.level,g.kind,JSON.stringify(g.lines)]);
    await conn.execute('UPDATE distributors SET total_commission=total_commission+? WHERE id=?',[g.amount,g.p.id]);
  }
  for (const id of new Set([...grants.values()].map(g=>g.p.id))) {
    const [[stats]]=await conn.execute("SELECT COUNT(DISTINCT order_id) AS n FROM distribution_orders WHERE distributor_id=? AND commission_level IN(1,3) AND status!='refunded'",[id]);
    await conn.execute('UPDATE distributors SET level=? WHERE id=?',[stats.n>=50?'diamond':stats.n>=10?'gold':'silver',id]);
  }
  await conn.execute('UPDATE orders SET referral_mode=?,distribution_processed=1 WHERE id=?',[mode,order.id]);
}
