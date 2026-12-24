<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { MessagePlugin, DialogPlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { useRouter, useRoute } from 'vue-router'
import { buildRouteNavigationQuery } from '@/utils/routeNavigation'
import { canAdvanceDelivery, paymentLabel, paymentTheme, paymentMoney } from '@/utils/fulfillmentPayment'
import ClinicalDetails from './ClinicalDetails.vue'
import MoldDialog from './MoldDialog.vue'
import FactoryBatches from './FactoryBatches.vue'
import { today } from './delivery'
import { useIsMobile } from '@/composables/useIsMobile'
import MobilePullList from '@/components/MobilePullList.vue'
const { isMobile } = useIsMobile()
const mobileLoadingMore = ref(false)
const view = ref('cases'), moldDialog = ref<any>(null), batchPanel = ref<any>(null)
const router = useRouter()
const route = useRoute()
const page = ref(1), pageSize = ref(50), total = ref(0), search = ref('')
function changePage(info: any) { page.value=info.current; pageSize.value=info.pageSize; load() }
function searchCases() { page.value=1; load() }
async function refresh() { await load(); await batchPanel.value?.load() }
async function openBatch(item:any) { view.value='batches'; await nextTick(); if(item.factory_batch_id)await batchPanel.value?.openDetail(item.factory_batch_id) }
const loading=ref(false), cases=ref<any[]>([]), admins=ref<any[]>([]), events=ref<any[]>([]), eventsVisible=ref(false), detailVisible=ref(false), detail=ref<any>(null), actionVisible=ref(false), actionType=ref(''), activeCase=ref<any>(null)
const fittingProducts=ref<any[]>([]), savingAction=ref(false)
let actionRequest=0
const form=ref<any>({technician_id:'',mold_no:'',storage_location:'',carrier:'',tracking_no:'',device_serial_no:'',note:''})
const selectedReturns=ref<number[]>([])
const canReceive=(item:any)=>canAdvanceDelivery(item)&&['awaiting_return','mold_batched','mold_shipped','factory_received','producing','factory_exception'].includes(item.status)
const labels:Record<string,string>={awaiting_return:'待回货',pending_assignment:'待分配技师',assigned:'待取模',mold_taken:'待送厂',mold_batched:'待回货',mold_shipped:'待回货',factory_received:'待回货',producing:'待回货',factory_exception:'待回货',device_received:'待试戴',ready_for_fitting:'待试戴',fitted:'已完成'}
const actionTitle=computed(()=>({assign:'分配技师',fitting:'确认试戴'} as any)[actionType.value]||'')
const staffName=(item:any)=>item.real_name||item.name||item.username
const genderLabel=(value:any)=>({1:'男',2:'女',male:'男',female:'女',男:'男',女:'女'} as any)[value]||'未设置'
const avatarColor=(name:string)=>['#5A85F5','#7C5CE0','#E6875A','#37A88D','#D96886'][String(name||'').charCodeAt(0)%5]
async function load(append=false){if(append){mobileLoadingMore.value=true}else{loading.value=true}try{const [a,b]:any[]=await Promise.all([request.get('/api/admin/fulfillment/cases',{params:{page:page.value,pageSize:pageSize.value,search:search.value.trim()||undefined}}),request.get('/api/admin/fulfillment/technicians')]);if(a.code===200){const incoming=a.data||[];if(append){const ids=new Set(cases.value.map((x:any)=>x.id));cases.value=[...cases.value,...incoming.filter((x:any)=>!ids.has(x.id))]}else{cases.value=incoming;selectedReturns.value=[]}total.value=Number(a.pagination?.total||0)}if(b.code===200)admins.value=b.data||[]}catch(e){if(!append){cases.value=[];total.value=0}console.error(e);MessagePlugin.error('加载履约数据失败')}finally{loading.value=false;mobileLoadingMore.value=false}}
async function handleMobileRefresh(){page.value=1;await load(false)}
async function handleMobileLoadMore(){if(loading.value||mobileLoadingMore.value||cases.value.length>=total.value)return;page.value+=1;await load(true)}
async function openAction(type:string,item:any){
  const requestId=++actionRequest
  activeCase.value=item;actionType.value=type;fittingProducts.value=[]
  const start=today(), next=new Date(start+'T00:00:00Z');next.setUTCDate(next.getUTCDate()+14)
  form.value={technician_id:item.technician_id||'',mold_no:'',storage_location:'',carrier:'',tracking_no:'',device_serial_no:'',note:'',device_product_id:'',initial_advancement:4,start_date:start,next_adjust_date:next.toISOString().slice(0,10)}
  if(type==='fitting'){
    try{
      const r:any=await request.get(`/api/admin/fulfillment/cases/${item.id}/detail`)
      if(requestId!==actionRequest)return
      if(r.code!==200)throw new Error(r.message)
      fittingProducts.value=(r.data.items||[]).filter((p:any)=>p.category==='device').filter((p:any,i:number,all:any[])=>all.findIndex(x=>x.product_id===p.product_id)===i)
      if(fittingProducts.value.length===1)form.value.device_product_id=String(fittingProducts.value[0].product_id)
    }catch(e:any){MessagePlugin.error(e.message||'获取交付设备失败');return}
  }
  actionVisible.value=true
}
async function saveAction(){
  if(!activeCase.value||savingAction.value)return
  if(actionType.value==='fitting'&&(!form.value.device_product_id||!form.value.start_date||form.value.initial_advancement===''||form.value.initial_advancement==null||!form.value.next_adjust_date)){MessagePlugin.warning('请选择交付设备并填写初始前移量、启动日期和下次复查日期');return}
  const path:any={assign:'/assign',fitting:'/fitting'}
  const payload={...form.value,technician_id:form.value.technician_id?Number(form.value.technician_id):undefined}
  savingAction.value=true
  try{const r:any=await request.post(`/api/admin/fulfillment/cases/${activeCase.value.id}${path[actionType.value]}`,payload);if(r.code!==200)throw new Error(r.message);MessagePlugin.success(actionType.value==='fitting'?'已确认试戴，复查安排已进入售后工作台':'操作已保存');actionVisible.value=false;await load()}catch(e:any){MessagePlugin.error(e.message||'操作失败')}finally{savingAction.value=false}
}

function confirmReceipt(ids:number[]){
 if(!ids.length||savingAction.value)return
 const dialog=DialogPlugin.confirm({header:'确认回货',body:`确认所选 ${ids.length} 件设备已回货并验收通过？`,confirmBtn:'确认回货',onConfirm:async()=>{
 savingAction.value=true
 try{await request.post('/api/admin/fulfillment/receipts',{case_ids:ids,confirmed:true});dialog.hide();await load();MessagePlugin.success('回货已确认')}
 catch(e:any){MessagePlugin.error(e.message||'确认失败')}finally{savingAction.value=false}
 }})
}
async function notify(item:any){try{const r:any=await request.post(`/api/admin/fulfillment/cases/${item.id}/notify-fitting`);if(r.code!==200)throw new Error(r.message);MessagePlugin.success('已通知患者试戴');await load()}catch(e:any){MessagePlugin.error(e.message||'通知失败')}}
async function showEvents(item:any){try{const r:any=await request.get(`/api/admin/fulfillment/cases/${item.id}/events`);if(r.code!==200)throw new Error(r.message);events.value=r.data||[];eventsVisible.value=true}catch(e:any){MessagePlugin.error(e.message||'获取履约记录失败')}}
async function showDetail(item:any){detail.value=null;try{const r:any=await request.get(`/api/admin/fulfillment/cases/${item.id}/detail`);if(r.code!==200)throw new Error(r.message);detail.value=r.data;detailVisible.value=true}catch(e:any){MessagePlugin.error(e.message||'获取履约资料失败')}}
const formatTime=(v:string)=>v?String(v).replace('T',' ').slice(0,16):'—'
onMounted(load)
</script>
<template>
  <div class="page-container">
    <div class="page-title-row">
      <div>
        <div class="page-title">交付管理</div>
        <div class="page-title-sub">管理取模、送厂清单、回货与试戴交付</div>
      </div>
      <div v-if="!isMobile" class="header-actions">
        <button class="btn btn-outline" @click="refresh"><AppIcon name="refresh" /> 刷新</button>
      </div>
    </div>
    <div class="filter-tabs"><button class="filter-tab" :class="{active:view==='cases'}" @click="view='cases'">患者交付</button><button class="filter-tab" :class="{active:view==='batches'}" @click="view='batches'">送厂批次</button></div>
    <FactoryBatches v-if="view==='batches'" ref="batchPanel" @changed="load" />
    <div v-else class="panel" :aria-busy="loading">
      <div class="filter-bar list-toolbar">
        <button v-if="!isMobile || selectedReturns.length > 0" v-permission="'fulfillment:receipt'" class="btn btn-primary" :disabled="!selectedReturns.length||savingAction" @click="confirmReceipt([...selectedReturns])">确认所选回货（{{selectedReturns.length}}）</button>
        <div v-if="!isMobile" class="list-toolbar-head">
          <h3>履约队列</h3>
          <span class="list-count">{{ total }} 条</span>
        </div>
        <form v-if="!isMobile" class="header-actions" @submit.prevent="searchCases"><input v-model="search" aria-label="搜索履约单" placeholder="患者、档案号、订单号"><button class="btn btn-outline" type="submit">搜索</button></form>
        <div v-else class="mobile-search-filter-row">
          <t-input
            v-model="search"
            name="fulfillment-search-keyword"
            placeholder="搜索患者、档案号、订单号"
            autocomplete="off"
            clearable
            @enter="searchCases"
            @clear="searchCases"
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
        </div>
      </div>
      <div class="panel-body">
        <table v-if="!isMobile" class="data-table" v-resizable>
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="全选待回货" :checked="cases.some(canReceive)&&cases.filter(canReceive).every(i=>selectedReturns.includes(i.id))" @change="selectedReturns=($event.target as HTMLInputElement).checked?cases.filter(canReceive).map(i=>i.id):[]"></th><th style="min-width: 90px;">履约单</th>
              <th style="min-width: 260px;">患者信息</th>
              <th style="min-width: 220px;">阻鼾器商品</th>
              <th style="min-width: 170px;">订单收款</th>
              <th style="min-width: 280px;">治疗处方 / 方案</th>
              <th style="min-width: 320px;">绑定物理阻鼾器 / 初始下颌前移量</th>
              <th style="min-width: 110px;">技师</th>
              <th style="min-width: 130px;">当前环节</th>
              <th style="min-width: 220px;">履约信息</th>
              <th style="width: 370px; min-width: 370px; text-align: right;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in cases" :key="item.id"><td><input v-if="canReceive(item)" v-model="selectedReturns" type="checkbox" :value="item.id" :aria-label="`选择${item.patient_name}回货`"></td>
              <td><span class="record-number">#{{ item.id }}</span></td>
              <td>
                <div class="patient">
                  <div class="avatar" :style="{ background: avatarColor(item.patient_name) }">{{ (item.patient_name || '—').slice(0, 1) }}</div>
                  <div class="patient-text">
                    <b>{{ item.patient_name || '—' }}</b>
                    <small>{{ item.patient_no || '—' }} · {{ genderLabel(item.patient_gender) }} · {{ item.patient_phone || '未留手机号' }}</small>
                  </div>
                </div>
              </td>
              <td><div class="clinical-cell">{{ item.device_product_names || item.devices?.map((d:any) => d.device_product_name || d.device_model).join('；') || '未记录阻鼾器商品' }}</div></td>
              <td>
                <t-tag :theme="paymentTheme(item)" size="small" variant="light">{{ paymentLabel(item) }}</t-tag>
                <small>订单应付：{{ paymentMoney(item.pay_amount) }}</small>
                <small v-if="!canAdvanceDelivery(item)" class="payment-warning">暂停交付，请核对关联订单</small>
                <t-button variant="text" theme="primary" size="small" @click="router.push({ path: `/order/detail/${item.order_id}`, query: buildRouteNavigationQuery(route) })">查看订单</t-button>
              </td>
              <td><div class="clinical-cell prescription-cell">{{ item.prescription || '未关联处方' }}</div></td>
              <td>
                <div class="clinical-cell">
                  <div v-for="(device, index) in item.devices" :key="index">
                    <b>{{ device.device_product_name || device.device_model }}</b>
                    <small>初始下颌前移量：{{ device.initial_advancement ?? '未记录' }} mm</small>
                  </div>
                  <span v-if="!item.devices?.length">未关联设备</span>
                </div>
              </td>
              <td>{{ item.technician_name || '待分配' }}</td>
              <td><t-tag :theme="item.status === 'fitted' ? 'success' : 'primary'" size="small" variant="light">{{ labels[item.status] || item.status }}</t-tag></td>
              <td>
                <small>订单：{{ item.order_no || '—' }}</small>
                <small v-if="item.mold_no">模具：{{ item.mold_no }}</small>

                <small v-if="item.factory_batch_no">送厂批次：{{ item.factory_batch_no }}</small>
                <small v-if="item.device_serial_no">设备：{{ item.device_serial_no }}</small>
              </td>
              <td style="text-align: right;">
                <div class="actions">
                  <button class="btn btn-xs btn-outline" @click="showDetail(item)">履约资料</button>
                  <button v-permission="'fulfillment:assign'" v-if="item.status === 'pending_assignment'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="openAction('assign', item)">分配</button>
                  <button v-permission="'fulfillment:mold'" v-if="item.status === 'assigned'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="moldDialog.open(item)">取模</button>
                  <button v-permission="'fulfillment:mold'" v-else-if="item.status!=='pending_assignment'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-outline" @click="moldDialog.open(item)">取模资料</button>
                  <button v-permission="'fulfillment:batch'" v-if="['mold_taken','awaiting_return','mold_batched','mold_shipped','factory_received','producing','factory_exception'].includes(item.status)" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="openBatch(item)">送厂批次</button>
                  <button v-permission="'fulfillment:receipt'" v-if="canReceive(item)" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-success" @click="confirmReceipt([item.id])">确认回货</button>
                  <button v-permission="'fulfillment:notify'" v-if="item.status === 'device_received'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="notify(item)">通知试戴</button>
                  <button v-permission="'fulfillment:fitting'" v-if="['device_received','ready_for_fitting'].includes(item.status)" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-success" @click="openAction('fitting', item)">确认试戴</button>
                  <button class="btn btn-xs btn-outline" @click="showEvents(item)">记录</button>
                </div>
              </td>
            </tr>
            <tr v-if="!cases.length"><td colspan="11" class="empty">暂无履约单。</td></tr>
          </tbody>
        </table>
        <MobilePullList
          v-else
          :has-more="cases.length < total"
          :loading-more="mobileLoadingMore"
          :item-count="cases.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div v-for="item in cases" :key="item.id" class="mobile-card is-clickable" @click="showDetail(item)">
            <div class="mobile-card-head">
              <label style="display: flex; align-items: center; gap: 10px;" @click.stop>
                <input v-if="canReceive(item)" v-model="selectedReturns" type="checkbox" :value="item.id">
                <div>
                  <div class="mobile-card-title">#{{ item.id }} · {{ item.patient_name || '—' }}</div>
                  <div class="mobile-card-sub">{{ item.patient_no || '—' }} · {{ item.patient_phone || '未留手机号' }}</div>
                </div>
              </label>
              <t-tag :theme="item.status === 'fitted' ? 'success' : 'primary'" size="small" variant="light">{{ labels[item.status] || item.status }}</t-tag>
            </div>
            <div class="mobile-card-body">
              <div class="mobile-card-row"><span>阻鼾器</span><span>{{ item.device_product_names || item.devices?.map((d:any) => d.device_product_name || d.device_model).join('；') || '未记录' }}</span></div>
              <div class="mobile-card-row"><span>订单收款</span><span>{{ paymentLabel(item) }} · {{ paymentMoney(item.pay_amount) }}</span></div>
              <div class="mobile-card-row"><span>负责技师</span><span>{{ item.technician_name || '待分配' }}</span></div>
            </div>
            <div class="mobile-card-actions" @click.stop>
              <button v-permission="'fulfillment:assign'" v-if="item.status === 'pending_assignment'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="openAction('assign', item)">分配</button>
              <button v-permission="'fulfillment:mold'" v-if="item.status === 'assigned'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="moldDialog.open(item)">取模</button>
              <button v-permission="'fulfillment:batch'" v-if="['mold_taken','awaiting_return','mold_batched','mold_shipped','factory_received','producing','factory_exception'].includes(item.status)" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="openBatch(item)">送厂批次</button>
              <button v-permission="'fulfillment:receipt'" v-if="canReceive(item)" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-success" @click="confirmReceipt([item.id])">确认回货</button>
              <button v-permission="'fulfillment:notify'" v-if="item.status === 'device_received'" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-primary" @click="notify(item)">通知试戴</button>
              <button v-permission="'fulfillment:fitting'" v-if="['device_received','ready_for_fitting'].includes(item.status)" :disabled="!canAdvanceDelivery(item)" class="btn btn-xs btn-success" @click="openAction('fitting', item)">确认试戴</button>
            </div>
          </div>
            <div v-if="!cases.length" class="mobile-card-empty">暂无履约单。</div>
          </div>
        </MobilePullList>
      </div>
      <t-pagination v-if="!isMobile" :current="page" :page-size="pageSize" :total="total" :page-size-options="[20,50,100]" @change="changePage" />
    </div>
  </div>
 <MoldDialog ref="moldDialog" @saved="load" />
 <t-dialog v-model:visible="actionVisible" :header="actionTitle" :confirm-loading="savingAction" :on-confirm="saveAction"><div class="form form-grid"><label v-if="actionType==='assign'">负责技师<t-select v-model="form.technician_id" placeholder="请选择"><t-option label="请选择" value="" /><t-option v-for="item in admins" :key="item.id" :label="staffName(item)" :value="String(item.id)" /></t-select></label><template v-if="actionType==='fitting'">
  <label class="full">绑定物理阻鼾器设备<t-select v-model="form.device_product_id" placeholder="请选择交付订单中的设备"><t-option label="请选择交付订单中的设备" value="" /><t-option v-for="item in fittingProducts" :key="item.product_id" :label="item.product_name" :value="String(item.product_id)" /></t-select></label>
  <label>初始下颌前移量（mm）<input v-model.number="form.initial_advancement" type="number" min="0" max="15" step="0.5"></label>
  <label>治疗启动日期<input v-model="form.start_date" type="date"></label>
  <label>下次微调复查日期 *<input v-model="form.next_adjust_date" type="date" :min="form.start_date"></label>
</template><label class="full">备注 / 结果<textarea v-model="form.note" rows="3"/></label></div></t-dialog>
 <t-dialog v-model:visible="eventsVisible" header="履约记录" :footer="false"><div v-for="event in events" :key="event.id" class="event"><b>{{event.event_type}}</b><span>{{event.actor_name||'系统'}} · {{formatTime(event.created_at)}}</span><p>{{event.detail||'—'}}</p></div><p v-if="!events.length" class="empty">暂无记录</p></t-dialog>
 <t-dialog v-model:visible="detailVisible" header="履约资料 · 门诊诊疗与病历建档" placement="center" width="min(1200px, 94vw)" :footer="false"><ClinicalDetails v-if="detail" :data="detail" /></t-dialog>
</template>
<style scoped>
.page-container { min-width: 0; }
.payment-warning { color: #b45309; }
.actions button:disabled { opacity: .45; cursor: not-allowed; }
.page-title-row { min-height: 50px; }
.header-actions { display: flex; gap: 8px; align-items: center; }
.header-actions input { width: 240px; max-width: 100%; min-width: 0; height: 36px; box-sizing: border-box; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 6px; font: inherit; font-size: 13px; }
.panel > :deep(.t-pagination) { box-sizing: border-box; padding: 12px 20px; }
.list-toolbar { min-height: 71px; box-sizing: border-box; flex-wrap: nowrap; }
.list-toolbar-head { display: flex; align-items: center; gap: 10px; }
.list-toolbar h3 { margin: 0; font-size: 13px; font-weight: 600; color: #374151; }
.list-count { font-size: 12px; color: #9CA3AF; white-space: nowrap; }
@media (max-width: 768px) {
  .list-toolbar { min-height: auto; padding: 4px 0 8px !important; gap: 10px !important; }
  .list-toolbar-head { width: 100%; justify-content: space-between; }
  .list-toolbar .header-actions { width: 100%; }
  .list-toolbar .header-actions input { flex: 1; width: auto; border-radius: 9999px; background: #fff; padding: 0 14px; }
  .list-toolbar .header-actions .btn { border-radius: 9999px; flex-shrink: 0; }
  .panel-body { padding: 0 !important; }
}
.record-number { font-family: monospace; font-weight: 600; color: var(--primary-500); }
.patient { display: flex; align-items: center; gap: 10px; min-width: 0; overflow: hidden; }
.avatar { width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #fff; font-weight: 700; font-size: 12px; flex-shrink: 0; }
.patient-text { min-width: 0; overflow: hidden; }
.patient-text b { color: #1F2937; font-weight: 600; }
.patient-text small { font-size: 11px; }
.patient-text b, .patient-text small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.data-table b, .data-table small { display: block; }
.data-table small { color: #9CA3AF; font-size: 12px; line-height: 1.6; }
.data-table .patient-text small { font-size: 11px; line-height: 22px; }
.clinical-cell { max-width: 288px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; }
.prescription-cell { max-width: 248px; }
.actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; }
.data-table .empty { text-align: center; color: #9CA3AF !important; }
.form { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; padding: 12px 0; }
.form label { display: flex; flex-direction: column; gap: 6px; color: #374151; font-size: 13px; font-weight: 600; }
.form .full { grid-column: 1 / -1; }
.form input, .form select, .form textarea { width: 100%; box-sizing: border-box; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; font: inherit; font-weight: 400; color: #1F2937; background: #fff; outline: none; }
.form input, .form select { height: 36px; }
.form input:focus, .form select:focus, .form textarea:focus { border-color: var(--primary-500); box-shadow: 0 0 0 2px rgba(59,107,245,.1); }
.event { padding: 12px 0; border-bottom: 1px solid #eef2f7; }
.event b { color: #1e40af; }
.event span { margin-left: 10px; font-size: 12px; color: #94a3b8; }
.event p { margin: 6px 0 0; color: #64748b; font-size: 12px; word-break: break-all; }
.empty { text-align: center; color: #9CA3AF; }
</style>
