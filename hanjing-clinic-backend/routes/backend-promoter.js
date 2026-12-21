import { referredPatient, referredMedical, referredDevice, referredPatientOrder } from '../promoter-patient-scope.js';
import jwt from 'jsonwebtoken';
import { createAsyncRouter } from '../async-router.js';
import { get,query,run,transaction } from '../db.js';
import { hashPassword,verifyPassword,JWT_SECRET,authenticatePromoterToken,decryptPII,encryptPII } from '../helpers.js';
import { createRateLimiter } from '../runtime-safety.js';
import { readCommissionLedger,settleCommissions,publicWithdrawAccount,withdrawStatus,getDistributionFeatureConfig } from '../distribution-ledger.js';
import { promoterQr } from '../backend-promoter-admin.js';
const app=createAsyncRouter(),dummy=hashPassword('unavailable-promoter-credential');
const identity=row=>({id:String(row.id),nickname:row.nickname,phone:decryptPII(row.contact_phone)||'',login_name:row.login_name,role_name:'推广员',role_code:'promoter',level:'',levelLabel:'推广员',inviteCode:row.invite_code,avatar_url:row.avatar_url||'',hasPassword:true,createdAt:row.created_at});
const needsReconciliation=(row,ledger)=>Number(row.total_commission)!==ledger.total||Number(row.available_commission)!==ledger.available||Number(row.withdrawn_amount)!==ledger.withdrawn;
app.post('/api/promoter/login',createRateLimiter({limit:process.env.NODE_ENV==='production'?15:100,windowMs:15*60*1000}),async(req,res)=>{
  const login=String(req.body.account||req.body.phone||'').trim(),password=String(req.body.password||'');
  const encryptedPhone=/^1[3-9]\d{9}$/.test(login)?encryptPII(login):null;
  const row=await get(
    `SELECT d.*,a.login_name,a.password_hash,a.token_version
     FROM promoter_accounts a
     JOIN distributors d ON d.id=a.distributor_id
     WHERE d.source_type='backend' AND (a.login_name=?${encryptedPhone?' OR d.contact_phone=?':''})
     ORDER BY (a.login_name=?) DESC
     LIMIT 1`,
    encryptedPhone?[login,encryptedPhone,login]:[login,login]
  );
  const valid=verifyPassword(password,row?.password_hash||dummy);
  if(!row||row.status!=='active'||!valid)return res.status(401).json({code:401,message:'推广员账号或密码错误'});
  const token=jwt.sign({scope:'promoter',promoter_id:row.id,token_version:row.token_version},JWT_SECRET,{expiresIn:'7d'});
  res.json({code:200,data:{token,user:identity(row)}});
});
app.post('/api/promoter/send-code',(_req,res)=>res.status(400).json({code:400,message:'请使用运营后台创建的推广员账号密码登录'}));
app.use('/api/promoter',authenticatePromoterToken);
const context=async req=>get(`SELECT d.*,a.login_name FROM distributors d JOIN promoter_accounts a ON a.distributor_id=d.id WHERE d.id=?`,[req.user.promoter_id]);
app.get('/api/promoter/me',async(req,res)=>res.json({code:200,data:identity(await context(req))}));
app.put('/api/promoter/profile',async(req,res)=>{const n=String(req.body.nickname||'').trim();if(!n||n.length>100)return res.status(400).json({code:400,message:'昵称无效'});await run('UPDATE distributors SET nickname=? WHERE id=?',[n,req.user.promoter_id]);res.json({code:200,message:'保存成功'})});
app.put('/api/promoter/password',async(req,res)=>{
  const {oldPassword,newPassword,confirmPassword}=req.body;
  if(typeof newPassword!=='string'||newPassword!==confirmPassword||newPassword.length<8||newPassword.length>64||!/[A-Za-z]/.test(newPassword)||!/[0-9]/.test(newPassword))return res.status(400).json({code:400,message:'新密码需8-64位且包含字母和数字，两次输入需一致'});
  await transaction(async conn=>{
    const [[row]]=await conn.execute('SELECT password_hash FROM promoter_accounts WHERE distributor_id=? FOR UPDATE',[req.user.promoter_id]);
    if(!row||!verifyPassword(String(oldPassword||''),row.password_hash))throw Object.assign(new Error('原始密码不正确'),{statusCode:400});
    await conn.execute('UPDATE promoter_accounts SET password_hash=?,token_version=token_version+1 WHERE distributor_id=?',[hashPassword(newPassword),req.user.promoter_id]);
  });
  res.json({code:200,message:'修改成功，请重新登录'});
});
const commissions=id=>query(`SELECT c.*,o.order_no,d.nickname AS promoter_name,c.buyer_name AS patient_name,
  (SELECT GROUP_CONCAT(product_name SEPARATOR '、') FROM order_items WHERE order_id=o.id) AS product_names
  FROM distribution_orders c JOIN orders o ON o.id=c.order_id JOIN distributors d ON d.id=c.distributor_id WHERE c.distributor_id=? ORDER BY c.id DESC`,[id]);
app.get('/api/promoter/commissions',async(req,res)=>{await settleCommissions(null,req.user.promoter_id);res.json({code:200,data:await commissions(req.user.promoter_id)})});
app.get('/api/promoter/qr',async(req,res)=>res.json({code:200,data:await promoterQr(req.user.promoter_id)}));
app.get('/api/promoter/dashboard',async(req,res)=>{
  const id=req.user.promoter_id;await settleCommissions(null,id);
  const row=await context(req),ledger=await transaction(conn=>readCommissionLedger(conn,id,null));
  const boundCountRow=await get(`SELECT COUNT(*) AS n FROM users u WHERE u.bound_promoter_id=? OR EXISTS(SELECT 1 FROM distribution_relationships r WHERE r.child_user_id=u.id AND r.parent_distributor_id=? AND r.level=1)`,[id,id]);
  const l1=Number(boundCountRow?.n||0),l2=0;
  const orders=await get(`SELECT COUNT(*) AS n,COALESCE(SUM(pay_amount),0) AS total FROM orders WHERE id IN(SELECT order_id FROM distribution_orders WHERE distributor_id=? AND status!='refunded')`,[id]);
  const referralPatients=await get(`SELECT COUNT(DISTINCT COALESCE(patient_id,user_id)) AS patient_count,COUNT(*) AS appointment_count FROM appointments WHERE referral_promoter_id=?`,[id]);
  const referralStats=await get(`SELECT
    COALESCE(SUM(CASE WHEN status!='refunded' THEN commission_amount ELSE 0 END),0) AS total_commission,
    COALESCE(SUM(CASE WHEN status='settled' THEN commission_amount ELSE 0 END),0) AS settled_commission,
    COALESCE(SUM(CASE WHEN status='pending' THEN commission_amount ELSE 0 END),0) AS frozen_commission,
    COUNT(DISTINCT CASE WHEN status!='refunded' AND commission_kind='referral_new' THEN order_id END) AS referral_new_count,
    COUNT(DISTINCT CASE WHEN status!='refunded' AND commission_kind='referral_existing' THEN order_id END) AS referral_existing_count
    FROM distribution_orders WHERE distributor_id=?`,[id]);
  const settledCommission=Number(referralStats?.settled_commission||0);
  res.json({code:200,data:{promoter:identity(row),summary:{teamCount:l1,teamLevel2Count:l2,totalInvites:l1+l2,referredPatientCount:Number(referralPatients?.patient_count||0),referredAppointmentCount:Number(referralPatients?.appointment_count||0),referralNewCount:Number(referralStats?.referral_new_count||0),referralExistingCount:Number(referralStats?.referral_existing_count||0),totalOrders:orders.n,totalSales:orders.total,availableCommission:Math.max(0,settledCommission-ledger.withdrawn-ledger.reserved),totalCommission:Number(referralStats?.total_commission||0),withdrawnAmount:ledger.withdrawn,frozenCommission:Number(referralStats?.frozen_commission||0),pendingWithdrawAmount:ledger.reserved,reconciliationRequired:needsReconciliation(row,ledger)},recentCommissions:(await commissions(id)).slice(0,10)}});
});
app.get('/api/promoter/team',async(req,res)=>{
  const search=String(req.query.search||'').trim().toLowerCase();
  const digits=search.replace(/[\s-]/g,'');
  const promoterId=req.user.promoter_id;
  const list=await query(`SELECT u.id,u.nickname,u.phone,1 AS relationLevel,u.created_at AS joinedAt,
    upperPromoter.nickname AS upperName,
    IF(member.id IS NULL,'小程序用户','小程序推广员') AS levelLabel,
    (SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id AND o.pay_at IS NOT NULL AND o.status!='refunded'
      AND EXISTS(SELECT 1 FROM distribution_orders c WHERE c.order_id=o.id AND c.distributor_id=? AND c.status!='refunded')) AS orderCount,
    (SELECT COALESCE(SUM(o.pay_amount),0) FROM orders o WHERE o.user_id=u.id AND o.pay_at IS NOT NULL AND o.status!='refunded'
      AND EXISTS(SELECT 1 FROM distribution_orders c WHERE c.order_id=o.id AND c.distributor_id=? AND c.status!='refunded')) AS totalSales
    FROM users u
    LEFT JOIN distributors member ON member.user_id=u.id
    LEFT JOIN distributors upperPromoter ON upperPromoter.id=?
    WHERE u.bound_promoter_id=?
       OR EXISTS(SELECT 1 FROM distribution_relationships r WHERE r.child_user_id=u.id AND r.parent_distributor_id=? AND r.level=1)
    ORDER BY u.id DESC`,[promoterId,promoterId,promoterId,promoterId,promoterId]);
  const filtered=search?list.filter(r=>{
    const fullPhone=decryptPII(r.phone)||'';
    return String(r.nickname||'').toLowerCase().includes(search)||String(r.upperName||'').toLowerCase().includes(search)||(/^\d{3,}$/.test(digits)&&fullPhone.includes(digits));
  }):list;
  res.json({code:200,data:{list:filtered.map(r=>({...r,phone:mask(r.phone),statusText:r.orderCount?'已成单':'已绑定'})),total:filtered.length}});
});
const mask=value=>{const s=decryptPII(value)||'';return s.length>=7?s.slice(0,3)+'****'+s.slice(-4):''};
// Referral accounts see appointment conversion, bound patients without appointments, and patient detail.
app.get('/api/promoter/patients',async(req,res)=>{
  const promoterId=req.user.promoter_id;
  const appointedList=await query(`SELECT a.id,a.appointment_no,a.appointment_date,a.appointment_time,a.status,p.name AS patient_name,
    p.patient_no,p.phone AS patient_phone,u.phone AS user_phone,
    a.user_id,a.patient_id,(SELECT COUNT(*) FROM orders o WHERE o.appointment_id=a.id AND o.pay_at IS NOT NULL
      AND o.status IN ('paid','processing','shipping','shipped','delivered','completed')
      AND o.type <> 'appointment_deposit'
      AND EXISTS(SELECT 1 FROM distribution_orders c WHERE c.order_id=o.id AND c.distributor_id=a.referral_promoter_id AND c.status!='refunded')) AS order_count
    FROM appointments a JOIN patients p ON p.id=a.patient_id LEFT JOIN users u ON u.id=COALESCE(p.user_id,a.user_id) WHERE a.referral_promoter_id=? ORDER BY a.id DESC`,[promoterId]);
  const boundOnlyList=await query(`SELECT p.id AS patient_id,p.user_id,p.name AS patient_name,p.patient_no,p.phone AS patient_phone,u.phone AS user_phone,p.created_at
    FROM patients p
    JOIN users u ON u.id=p.user_id
    WHERE u.bound_promoter_id=?
      AND NOT EXISTS(SELECT 1 FROM appointments a WHERE a.patient_id=p.id AND a.referral_promoter_id=?)
    ORDER BY p.id DESC`,[promoterId,promoterId]);
  const list=[
    ...appointedList.map(r=>({...r,id:String(r.id),patient_id:String(r.patient_id),patient_no:r.patient_no||'',name:r.patient_name,patientName:r.patient_name,phone:mask(r.patient_phone)||mask(r.user_phone),progressCode:r.order_count?'purchased':'appointed',progressLabel:r.order_count?'已成单':'已预约',orderCount:r.order_count,appointmentCount:1})),
    ...boundOnlyList.map(r=>({id:`bound-${r.patient_id}`,appointment_no:'',appointment_date:null,appointment_time:'',status:'bound',patient_id:String(r.patient_id),user_id:r.user_id,patient_no:r.patient_no||'',name:r.patient_name,patientName:r.patient_name,phone:mask(r.patient_phone)||mask(r.user_phone),progressCode:'bound',progressLabel:'已绑定',orderCount:0,appointmentCount:0,created_at:r.created_at}))
  ];
  res.json({code:200,data:{list,total:list.length}});
});
app.get('/api/promoter/patients/:id',async(req,res)=>{
  const promoterId=req.user.promoter_id;
  const {id}=req.params;
  if(!/^[1-9]\d*$/.test(id))return res.status(400).json({code:400,message:'患者编号无效'});
  try{
    const patientScope=referredPatient(promoterId,'p'), medicalScope=referredMedical(promoterId,'r'), deviceScope=referredDevice(promoterId,'pd'), orderScope=referredPatientOrder(promoterId,id,'o');
    const patient=await get(
      `SELECT p.id, p.user_id, p.name, p.relation, p.gender, p.age, p.phone, p.has_snore,
              p.created_at, p.patient_no, p.source,
              u.nickname as user_nickname, u.phone as user_phone, COALESCE(ml.code, 'normal') AS member_level, ml.name AS member_level_name
       FROM patients p
       JOIN users u ON p.user_id = u.id
       LEFT JOIN user_memberships um ON um.user_id = u.id
       LEFT JOIN member_levels ml ON ml.id = um.level_id
       WHERE p.id = ? AND ${patientScope.sql}`,
      [id,...patientScope.params]
    );

    if(!patient){
      return res.status(404).json({code:404,message:'患者不存在'});
    }

    const appointments=await query(
      `SELECT a.*, d.name as doctor_name, d.title as doctor_title, d.specialty as doctor_specialty, s.name as store_name
       FROM appointments a
       LEFT JOIN doctors d ON a.doctor_id = d.id
       LEFT JOIN stores s ON a.store_id = s.id
       WHERE a.patient_id = ? AND a.referral_promoter_id=?
       ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`,
      [id,promoterId]
    );

    const totalSpentRow=await get(
      `SELECT COALESCE(SUM(pay_amount), 0) as total_spent
       FROM orders o
       WHERE o.user_id = ? AND ${orderScope.sql} AND status IN ('paid', 'processing', 'shipping', 'shipped', 'delivered', 'completed')`,
      [patient.user_id,...orderScope.params]
    );

    const medicalRecords=await query(
      `SELECT r.id, r.patient_id, r.doctor_id, r.store_id, r.visit_date, r.diagnosis,
              r.prescription, r.doctor_advice, r.note,
              d.name as doctor_name, d.title as doctor_title, d.specialty as doctor_specialty, s.name as store_name
       FROM medical_records r
       LEFT JOIN doctors d ON r.doctor_id = d.id
       LEFT JOIN stores s ON r.store_id = s.id
       WHERE r.patient_id = ? AND ${medicalScope.sql}
       ORDER BY r.visit_date DESC, r.id DESC`,
      [id,...medicalScope.params]
    );

    const tr=await get(
      `SELECT pd.*,
              COALESCE(pd.bound_at, pd.created_at) AS start_date,
              d.name as doctor_name
       FROM patient_devices pd
       LEFT JOIN doctors d ON pd.bind_doctor_id = d.id
       WHERE pd.patient_id = ? AND pd.status = 'active' AND ${deviceScope.sql} ORDER BY pd.id DESC LIMIT 1`,
      [id,...deviceScope.params]
    );
    let wearingLogs=[];
    if(tr){
      wearingLogs=await query(
        `SELECT * FROM wearing_logs WHERE patient_device_id = ? AND source = 'mini_program_checkin' ORDER BY date DESC LIMIT 30`,
        [tr.patient_device_id||tr.id]
      );
    }

    const orders=await query(
      `SELECT o.*, u.nickname as buyer_nickname, u.phone as buyer_phone
       FROM orders o
       JOIN users u ON o.user_id = u.id
       WHERE o.user_id = ? AND ${orderScope.sql}
       ORDER BY o.created_at DESC`,
      [patient.user_id,...orderScope.params]
    );
    const orderIds=orders.map(o=>o.id);
    let allOrderItems=[];
    if(orderIds.length>0){
      const placeholders=orderIds.map(()=>'?').join(',');
      allOrderItems=await query(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`,orderIds);
    }
    const orderItemsMap={};
    allOrderItems.forEach(item=>{
      if(!orderItemsMap[item.order_id])orderItemsMap[item.order_id]=[];
      orderItemsMap[item.order_id].push(item);
    });
    for(const order of orders){
      order.items=orderItemsMap[order.id]||[];
      order.buyer_phone=mask(order.buyer_phone);
      try{
        order.shipping_address=typeof order.shipping_address==='string'?JSON.parse(order.shipping_address):order.shipping_address;
      }catch(_e){}
    }

    const ess=await get(
      `SELECT report.* FROM ess_assessments report
       WHERE (report.patient_id=? OR (report.patient_id IS NULL AND report.user_id=?))
         AND EXISTS(SELECT 1 FROM appointments report_visit WHERE report_visit.ess_assessment_id=report.id AND report_visit.patient_id=? AND report_visit.referral_promoter_id=?)
       ORDER BY created_at DESC LIMIT 1`,
      [id, patient.user_id,id,promoterId]
    );
    const snore=await get(
      `SELECT report.* FROM snore_assessments report
       WHERE (report.patient_id=? OR (report.patient_id IS NULL AND report.user_id=?))
         AND EXISTS(SELECT 1 FROM appointments report_visit WHERE report_visit.snore_assessment_id=report.id AND report_visit.patient_id=? AND report_visit.referral_promoter_id=?)
       ORDER BY created_at DESC LIMIT 1`,
      [id, patient.user_id,id,promoterId]
    );
    const wearingStats=await get(
      `SELECT COUNT(wl.id) as total_days,
              COALESCE(AVG(wl.wear_duration), 0) as avg_duration,
              COALESCE(AVG(wl.comfort), 0) as avg_comfort,
              COALESCE(AVG(COALESCE(wl.pain_score,
                CASE
                  WHEN wl.comfort >= 5 THEN 0
                  WHEN wl.comfort = 4 THEN 2
                  WHEN wl.comfort = 3 THEN 4
                  WHEN wl.comfort = 2 THEN 6
                  WHEN wl.comfort = 1 THEN 8
                  ELSE 0
                END
              )), 0) as avg_pain_score,
              COALESCE(AVG(wl.ahi_index), 0) as avg_ahi
       FROM patient_devices pd
       LEFT JOIN wearing_logs wl ON wl.patient_device_id = pd.id AND wl.source = 'mini_program_checkin'
       WHERE pd.patient_id = ? AND ${deviceScope.sql}`,
      [id,...deviceScope.params]
    );

    const familyMembers=await query(
      `SELECT p.id, p.name, p.relation, p.gender, p.age, p.phone FROM patients p WHERE p.user_id = ? AND ${patientScope.sql}`,
      [patient.user_id,...patientScope.params]
    );
    const familyMembersWithDiagnostics=[];
    for(const member of familyMembers){
      familyMembersWithDiagnostics.push({
        id: member.id.toString(),
        name: member.name,
        relation: member.relation,
        gender: member.gender,
        age: member.age,
        phone: mask(member.phone)
      });
    }

    patient.phone=mask(patient.phone)||mask(patient.user_phone);
    patient.user_phone=mask(patient.user_phone);

    res.json({
      code:200,
      data:{
        id:patient.id,name:patient.name,patient_no:patient.patient_no,relation:patient.relation,
        gender:patient.gender,age:patient.age,phone:patient.phone,source:patient.source,
        created_at:patient.created_at,member_level:patient.member_level,member_level_name:patient.member_level_name,
        total_spent:Number(totalSpentRow?.total_spent||0),
        latest_medical_record:medicalRecords[0]||null,
        active_treatment:tr?{...tr,logs:wearingLogs}:null,
        appointments:appointments.map(a=>({id:a.id,appointment_date:a.appointment_date,status:a.status})),
        medical_records:medicalRecords,
        orders:orders.map(o=>({id:o.id,order_no:o.order_no,created_at:o.created_at,pay_amount:o.pay_amount,status:o.status,
          delivery_type:o.type==='online'?'express':o.type?'pickup':'',
          items:o.items.map(i=>({id:i.id,product_name:i.product_name,quantity:i.quantity}))})),
        sleep_diagnostics:{
          ess:ess||null,
          snore:snore||null,
          wearing:wearingStats||null
        },
        family_members:familyMembersWithDiagnostics
      }
    });
  }catch(error){
    console.error('Failed to get promoter patient detail:',error);
    res.status(500).json({code:500,message:'获取患者详情失败'});
  }
});
app.get('/api/promoter/products',async(_req,res)=>res.json({code:200,data:await query("SELECT id,name,description,image_url,price,stock,backend_referral_enabled,backend_rate_x,backend_rate_y FROM products WHERE status IN ('on', 'admin_only') AND deleted_at IS NULL AND backend_referral_enabled=1")}));
app.get('/api/promoter/withdraws',async(req,res)=>{const rows=await query('SELECT * FROM withdraw_records WHERE distributor_id=? ORDER BY id DESC',[req.user.promoter_id]);res.json({code:200,data:rows.map(r=>({id:String(r.id),amount:r.amount,fee:r.fee,actualAmount:r.actual_amount,status:withdrawStatus(r.status),accountInfo:publicWithdrawAccount(r.account_info),createdAt:r.created_at,completedAt:r.completed_at}))})});
app.post('/api/promoter/withdraws',async(req,res)=>{
  const config=await getDistributionFeatureConfig(),amount=Number(req.body.amount),account=String(req.body.account||'').trim();
  const bankName=String(req.body.bankName||'').trim(),accountName=String(req.body.accountName||'').trim();
  if(!config.enableDistribution||!Number.isSafeInteger(amount)||amount<config.minWithdrawAmount||!/^\d{10,30}$/.test(account)||!bankName||bankName.length>100||!accountName||accountName.length>100)return res.status(400).json({code:400,message:'请检查提现金额、银行、户名和银行账号'});
  await settleCommissions(null,req.user.promoter_id);
  await transaction(async conn=>{
    const [[row]]=await conn.execute('SELECT * FROM distributors WHERE id=? FOR UPDATE',[req.user.promoter_id]);
    const ledger=await readCommissionLedger(conn,req.user.promoter_id,null);
    if(needsReconciliation(row,ledger))throw Object.assign(new Error('佣金账务待核对，请联系运营'),{statusCode:409});
    if(amount>ledger.available)throw Object.assign(new Error('可提现余额不足'),{statusCode:400});
    const fee=Math.round(amount*config.withdrawFeeRates.bank);
    await conn.execute(`INSERT INTO withdraw_records(user_id,distributor_id,amount,fee,actual_amount,status,account_info) VALUES(NULL,?,?,?,?,'pending',?)`,[req.user.promoter_id,amount,fee,amount-fee,JSON.stringify({method:'bank',bankName,accountName,label:'尾号'+account.slice(-4),accountNoEncrypted:encryptPII(account)})]);
    await conn.execute('UPDATE distributors SET available_commission=available_commission-? WHERE id=?',[amount,req.user.promoter_id]);
  });res.json({code:200,message:'提现申请已提交'});
});
export default app;
