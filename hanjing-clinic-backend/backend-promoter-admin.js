import { readScopedPromoters } from './distribution-read-scope.js';
import crypto from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { get, query, run, transaction } from './db.js';
import { authenticateToken, hashPassword, encryptPII, decryptPII } from './helpers.js';
import { getWechatMiniAccessToken } from './wechatMiniToken.js';

const PNG_SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);

function qrImageType(bytes) {
  if (!Buffer.isBuffer(bytes)) return;
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const imageChunks = [];
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const size = bytes.readUInt32BE(offset);
      const type = bytes.toString('ascii', offset + 4, offset + 8);
      const next = offset + 12 + size;
      if (next > bytes.length) return;
      if (offset === 8 && (type !== 'IHDR' || size !== 13 ||
          !bytes.readUInt32BE(offset + 8) || !bytes.readUInt32BE(offset + 12))) return;
      if (type === 'IDAT' && size > 0) imageChunks.push(bytes.subarray(offset + 8, next - 4));
      if (type === 'IEND') {
        if (size !== 0 || !imageChunks.length || next !== bytes.length) return;
        try {
          // Bound decompression for the 430 px codes, including previously cached images.
          const pixels = inflateSync(Buffer.concat(imageChunks), { maxOutputLength: 8 * 1024 * 1024 });
          if (pixels.length > 0) return 'image/png';
        } catch {
          return;
        }
        return;
      }
      offset = next;
    }
    return;
  }
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  let hasFrame = false;
  for (let offset = 2; offset + 4 <= bytes.length - 2;) {
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length - 2) return;
    const size = bytes.readUInt16BE(offset);
    const next = offset + size;
    if (size < 2 || next > bytes.length - 2) return;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (size < 11 || !bytes.readUInt16BE(offset + 3) || !bytes.readUInt16BE(offset + 5)) return;
      hasFrame = true;
    }
    if (marker === 0xda) {
      if (hasFrame && size >= 8 && next < bytes.length - 2) return 'image/jpeg';
      return;
    }
    offset = next;
  }
}

export async function promoterQr(id) {
  const env=process.env.WX_MINI_QRCODE_ENV|| (process.env.NODE_ENV==='production'?'release':'trial');
  const appId=String(process.env.WX_MINI_APP_ID||'').trim();
  const imageData=(bytes,type)=>'data:'+type+';base64,'+bytes.toString('base64');
  const row=await get(`SELECT c.* FROM promoter_codes c JOIN distributors d ON d.id=c.distributor_id
    WHERE c.distributor_id=? AND c.active=1 AND d.status='active' ORDER BY c.created_at DESC LIMIT 1`,[id]);
  if(!row)throw Object.assign(new Error('推广码不存在或已停用'),{statusCode:404});
  if(row.qr_environment===env && row.qr_app_id===appId) {
    const cachedType = qrImageType(row.image);
    if (cachedType) return {code:row.code,image:imageData(row.image,cachedType)};
  }
  const token=await getWechatMiniAccessToken();
  const response=await fetch('https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token='+encodeURIComponent(token),{
    method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(15000),
    body:JSON.stringify({page:'pages/index/index',scene:'ref='+row.code,check_path:false,env_version:env,width:430})});
  const bytes=Buffer.from(await response.arrayBuffer());
  const type = response.ok && qrImageType(bytes);
  if(!type)throw Object.assign(new Error('微信小程序码生成失败，请检查小程序配置后重试'),{statusCode:503});
  await run('UPDATE promoter_codes SET image=?,qr_environment=?,qr_app_id=? WHERE code=?',[bytes,env,appId,row.code]);
  return {code:row.code,image:imageData(bytes,type)};
}
export function registerBackendPromoterAdmin(app) {
  app.post('/api/admin/distribution/promoters',authenticateToken,async(req,res)=>{
    const {nickname,login_name,password,phone,avatar_url}=req.body;
    const phoneClean=String(phone||'').trim(),avatarClean=String(avatar_url||'').trim();
    let avatarPath='';
    try{avatarPath=avatarClean?(avatarClean.startsWith('/')?avatarClean:new URL(avatarClean).pathname):''}catch{}
    if(typeof nickname!=='string'||!nickname.trim()||nickname.length>100||typeof login_name!=='string'||! /^[a-zA-Z0-9_@.\-]{4,64}$/.test(login_name)||typeof password!=='string'||password.length<8||password.length>64||!/[A-Za-z]/.test(password)||!/[0-9]/.test(password)||phoneClean&&!/^1[3-9]\d{9}$/.test(phoneClean)||avatarClean&&(!/^\/uploads\/admin\/images\/promoter-avatar\/[a-zA-Z0-9_.-]+$/.test(avatarPath)||avatarClean.length>255))return res.status(400).json({code:400,message:'请填写推广员姓名、4-64位账号及8-64位字母数字密码；联系电话选填，填写时需为有效手机号'});
    try {
      const id=await transaction(async conn=>{
        const code='BP'+crypto.randomBytes(12).toString('hex');
        const [created]=await conn.execute(`INSERT INTO distributors(user_id,nickname,avatar_url,invite_code,source_type,contact_phone,created_by,status)
          VALUES(NULL,?,?,?,'backend',?,?,'active')`,[nickname.trim(),avatarPath||null,code,phoneClean?encryptPII(phoneClean):null,req.user.id]);
        await conn.execute('INSERT INTO promoter_accounts(distributor_id,login_name,password_hash) VALUES(?,?,?)',[created.insertId,login_name,hashPassword(password)]);
        await conn.execute('INSERT INTO promoter_codes(code,distributor_id) VALUES(?,?)',[code,created.insertId]);
        await conn.execute("INSERT INTO audit_logs(admin_id,action,target_type,target_id,details,status) VALUES(?,'create_backend_promoter','distributor',?,?,'success')",[req.user.id,String(created.insertId),JSON.stringify({nickname:nickname.trim(),login_name,has_avatar:Boolean(avatarClean),has_phone:Boolean(phoneClean)})]);
        return created.insertId;
      });
      let qr=null,qrError='';try{qr=await promoterQr(id)}catch(e){qrError=e.message}
      res.json({code:200,data:{id,qr,qrError},message:'推广员已创建'});
    }catch(e){if(e.code==='ER_DUP_ENTRY')return res.status(409).json({code:409,message:'登录账号已存在'});throw e}
  });
  app.get('/api/admin/distribution/promoters/:id/qr',authenticateToken,async(req,res)=>{
    if(!(await readScopedPromoters(req.user,req.params.id)).length)return res.status(404).json({code:404,message:'推广员不存在或无权访问'});
    res.json({code:200,data:await promoterQr(req.params.id)});
  });
  app.put('/api/admin/distribution/promoters/:id',authenticateToken,async(req,res)=>{
    const [existing]=await readScopedPromoters(req.user,req.params.id);
    if(!existing)return res.status(404).json({code:404,message:'推广员不存在或无权访问'});
    const nickname=typeof req.body.nickname==='string'?req.body.nickname.trim():'';
    const phoneClean=typeof req.body.phone==='string'?req.body.phone.trim():'';
    const level=typeof req.body.level==='string'?req.body.level.trim():(existing.level||'bronze');
    const hasAvatarField=Object.prototype.hasOwnProperty.call(req.body,'avatar_url');
    const avatarClean=hasAvatarField?String(req.body.avatar_url||'').trim():String(existing.avatar_url||'').trim();
    let avatarPath='';
    try{avatarPath=avatarClean?(avatarClean.startsWith('/')?avatarClean:new URL(avatarClean).pathname):''}catch{}
    if(!nickname||nickname.length>100||!['bronze','silver','gold','diamond'].includes(level)||(phoneClean&&!/^1[3-9]\d{9}$/.test(phoneClean))||(avatarClean&&(!/^\/uploads\/admin\/images\/promoter-avatar\/[a-zA-Z0-9_.-]+$/.test(avatarPath)||avatarClean.length>255))){
      return res.status(400).json({code:400,message:'请填写1-100位推广员姓名与有效等级；联系电话选填，填写时需为11位有效手机号'});
    }
    await transaction(async conn=>{
      await conn.execute(
        'UPDATE distributors SET nickname=?, contact_phone=?, level=?, avatar_url=? WHERE id=?',
        [nickname,phoneClean?encryptPII(phoneClean):null,level,avatarPath||null,req.params.id]
      );
      await conn.execute(
        "INSERT INTO audit_logs(admin_id,action,target_type,target_id,details,status) VALUES(?,'update_promoter','distributor',?,?,'success')",
        [req.user.id,String(req.params.id),JSON.stringify({nickname,level,has_phone:Boolean(phoneClean),has_avatar:Boolean(avatarPath)})]
      );
    });
    res.json({code:200,message:'推广员信息已更新',data:{id:existing.id,name:nickname,phone:phoneClean,level,avatar_url:avatarPath||''}});
  });
  app.put('/api/admin/distribution/promoters/:id/password',authenticateToken,async(req,res)=>{
    const password=req.body.password;
    if(typeof password!=='string'||password.length<8||password.length>64||!/[A-Za-z]/.test(password)||!/[0-9]/.test(password))return res.status(400).json({code:400,message:'密码需8-64位且包含字母和数字'});
    await transaction(async conn=>{
      const [result]=await conn.execute('UPDATE promoter_accounts SET password_hash=?,token_version=token_version+1 WHERE distributor_id=?',[hashPassword(password),req.params.id]);
      if(!result.affectedRows)throw Object.assign(new Error('后台推广员账号不存在'),{statusCode:404});
      await conn.execute("INSERT INTO audit_logs(admin_id,action,target_type,target_id,details,status) VALUES(?,'reset_promoter_password','distributor',?,'{}','success')",[req.user.id,String(req.params.id)]);
    });
    res.json({code:200,message:'密码已重置，旧登录已失效'});
  });
  app.get('/api/admin/distribution/promoters',authenticateToken,async(req,res)=>{
    const list=await readScopedPromoters(req.user);
    res.json({code:200,data:list.map(r=>({...r,user_phone:decryptPII(r.user_phone)||''}))});
  });
}
