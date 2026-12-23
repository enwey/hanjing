<script setup lang="ts">
import { genderLabel } from '@/utils/gender'
import { hasPermission } from '@/utils/permission'
import AppointmentChargeDialog from '@/components/AppointmentChargeDialog.vue'
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { buildRouteNavigationQuery } from '@/utils/routeNavigation'
import { MessagePlugin, QRCode } from 'tdesign-vue-next'
import request from '@/utils/request'
import { createCheckoutLifecycle, type CheckoutAttempt } from '@/utils/checkoutLifecycle'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import PatientCreateDialog from '@/components/PatientCreateDialog.vue'
import { useIsMobile } from '@/composables/useIsMobile'
import MobilePullList from '@/components/MobilePullList.vue'

const { isMobile } = useIsMobile()
const mobileStoreSheetOpen = ref(false)
import {
  createBillingItem,
  updateBillingItemPriceInput,
  commitBillingItemPrice,
  serializeBillingItems,
  createCashierSession,
  appointmentBillingItems,
  createCheckoutReceiptResult,
  confirmedCashierReceipt,
  fetchCheckoutProducts,
  findCheckoutProduct,
  type CheckoutProduct,
  type BillingItem
} from '@/utils/checkoutProducts'
import TechnicianSelect from '@/components/TechnicianSelect.vue'
import { createNativePay, getAdminPayStatus, isPaidStatus, submitMicropay } from '@/utils/wechatCashier'
import { speakMandarin } from '@/utils/speech'

const router = useRouter()
const route = useRoute()

interface QueueItem {
  id: string;
  patientId: string;
  no: string;
  patientName: string;
  phone: string;
  doctorName: string;
  doctorId: string;
  storeName: string;
  timeSlot: string;
  symptom: string;
  status: string;
  originalIndex?: number;
  postponeCount?: number;
  cashierOrderId?: number | null;
  cashierOrderNo?: string;
  cashierOrderStatus?: string;
}

const getTodayDateString = () => {
  const d = new Date()
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const appointments = ref<QueueItem[]>([])
const schedules = ref<any[]>([])
const stores = ref<any[]>([])
const loading = ref(false)

const fetchAppointments = async (isSilent = false) => {
  if (!isSilent) loading.value = true
  try {
    const todayStr = getTodayDateString()
    const res: any = await request.get(`/api/admin/appointments?date=${todayStr}`)
    const activeAppts = res.data.filter((item: any) => 
      !['pending_payment', 'cancelled', 'no_show'].includes(item.status)
    )
    appointments.value = activeAppts.map((item: any, index: number) => ({
      id: item.id.toString(),
      patientId: item.patient_id.toString(),
      no: item.appointment_no,
      patientName: item.patient_name,
      phone: item.patient_phone,
      doctorName: item.doctor_name,
      doctorId: item.doctor_id.toString(),
      storeName: item.store_name,
      timeSlot: item.appointment_time,
      symptom: item.symptom_desc || '无主诉描述',
      status: item.status,
      originalIndex: index,
      postponeCount: item.postpone_count || 0,
      cashierOrderId: item.cashier_order_id || null,
      cashierOrderNo: item.cashier_order_no || '',
      cashierOrderStatus: item.cashier_order_status || ''
    }))

    const schedRes: any = await request.get(`/api/admin/appointments/options/schedules?date=${todayStr}`)
    schedules.value = schedRes.data || []
  } catch (error) {
    console.error(error)
    if (!isSilent) MessagePlugin.error('获取排队与排班数据失败')
  } finally {
    if (!isSilent) loading.value = false
  }
}

const userInfo = (() => {
  const raw = localStorage.getItem('user_info')
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
})()

// Time slot filter state
const activeTimeSlot = ref('all')

const selectedStore = ref(localStorage.getItem('queue_selected_store') || (userInfo.store_name || 'all'))
const searchKeyword = ref('')
const storeOptions = computed(() => stores.value.map(store => store.name))

const fetchStores = async () => {
  try {
    const res: any = await request.get('/api/admin/appointments/options/stores')
    stores.value = res.data || []
    if (selectedStore.value !== 'all' && !storeOptions.value.includes(selectedStore.value)) {
      selectedStore.value = 'all'
    }
  } catch (error) {
    console.error('获取门店列表失败:', error)
  }
}

watch(selectedStore, (newVal) => {
  localStorage.setItem('queue_selected_store', newVal)
  activeTimeSlot.value = 'all'
})

// Extract all waiting list items globally to count slots and show numbers
const allWaitingItems = computed(() => {
  return appointments.value
    .filter(item => !['pending_payment', 'cancelled', 'no_show'].includes(item.status))
    .filter(item => selectedStore.value === 'all' || item.storeName.includes(selectedStore.value))
})

// Dynamically extract and sort unique time slots that have waiting patients
const uniqueTimeSlots = computed(() => {
  const slots = new Set<string>()
  allWaitingItems.value.forEach(item => {
    if (item.timeSlot) {
      slots.add(item.timeSlot)
    }
  })
  return Array.from(slots).sort()
})

// Count waiting patients in a specific time slot
function getSlotCount(slot: string) {
  return allWaitingItems.value.filter(item => item.timeSlot === slot).length
}

// Get doctor avatar background color
function getDoctorAvatarBg(doctorId: string) {
  const gradients = [
    'linear-gradient(135deg, #3B6BF5, #2A52D4)',
    'linear-gradient(135deg, #8B5CF6, #6D28D9)',
    'linear-gradient(135deg, #EC4899, #BE185D)',
    'linear-gradient(135deg, #10B981, #047857)'
  ]
  const idx = parseInt(doctorId) || 0
  return gradients[idx % gradients.length]
}

// Badge style for filter tabs
function getBadgeStyle(isActive: boolean) {
  return {
    opacity: isActive ? '0.9' : '0.6',
    fontSize: '11px',
    fontWeight: '500',
    background: isActive ? 'rgba(255, 255, 255, 0.25)' : '#F3F4F6',
    color: isActive ? '#FFF' : '#6B7280',
    padding: '1px 5px',
    borderRadius: '10px',
    display: 'inline-block',
    lineHeight: '1.2',
    marginLeft: '6px'
  }
}

// Group appointments by doctor according to doctor schedules
const doctorQueues = computed(() => {
  // 1. Filter schedules by current store (if not 'all')
  const filteredSchedules = schedules.value.filter(s => {
    return selectedStore.value === 'all' || s.store_name.includes(selectedStore.value)
  })

  // 2. Extract unique doctors based on schedules
  const docMap: Record<string, { doctorId: string; doctorName: string; storeName: string }> = {}
  filteredSchedules.forEach(s => {
    const docIdStr = s.doctor_id.toString()
    if (!docMap[docIdStr]) {
      docMap[docIdStr] = {
        doctorId: docIdStr,
        doctorName: s.doctor_name,
        storeName: s.store_name
      }
    }
  })

  // 3. Construct queues for these scheduled doctors
  const kw = searchKeyword.value.trim().toLowerCase()
  const queues = Object.values(docMap).map(doc => {
    // Find all active appointments of this doctor at the selected store
    const doctorAppts = appointments.value.filter(a => {
      if (a.doctorId !== doc.doctorId) return false
      return selectedStore.value === 'all' || a.storeName.includes(selectedStore.value)
    })
    
    let current: QueueItem | null = null
    const waitingList: QueueItem[] = []
    
    for (const appt of doctorAppts) {
      if (appt.status === 'checked_in') {
        current = appt
      } else if (appt.status === 'confirmed' || appt.status === 'called' || appt.status === 'pending' || appt.status === 'waiting') {
        waitingList.push(appt)
      }
    }

    // Sort waitingList based on postponed list
    waitingList.sort((a, b) => {
      const aPostpone = a.postponeCount || 0
      const bPostpone = b.postponeCount || 0
      if (aPostpone !== bPostpone) {
        return aPostpone - bPostpone
      }
      const aIndex = a.originalIndex !== undefined ? a.originalIndex : 999999
      const bIndex = b.originalIndex !== undefined ? b.originalIndex : 999999
      return aIndex - bIndex
    })
    
    // Filter waitingList by activeTimeSlot
    let filteredList = waitingList
    if (activeTimeSlot.value !== 'all') {
      filteredList = waitingList.filter(item => item.timeSlot === activeTimeSlot.value)
    }
    
    return {
      doctorId: doc.doctorId,
      doctorName: doc.doctorName,
      storeName: doc.storeName,
      current,
      waitingList: filteredList
    }
  })
  if (!kw) return queues
  return queues.filter(q =>
    q.doctorName.toLowerCase().includes(kw) ||
    q.storeName.toLowerCase().includes(kw) ||
    (q.current && q.current.patientName.toLowerCase().includes(kw)) ||
    q.waitingList.some(item => item.patientName.toLowerCase().includes(kw))
  )
})

// Match the workbench: calling does not start a consultation.
const callPatient = async (item: QueueItem, doctorName: string) => {
  const text = `请患者 ${item.patientName}，到 ${doctorName} 医生诊室就诊。`
  if (speakMandarin(text)) {
    MessagePlugin.success(text)
  } else {
    MessagePlugin.warning('浏览器不支持语音播报，已通过系统弹窗提示')
  }
  if (item.status === 'checked_in') return
  try {
    await request.put(`/api/admin/appointments/${item.id}`, { status: 'called' })
    fetchAppointments()
  } catch (error) {
    console.error('叫号状态更新失败:', error)
    MessagePlugin.error('叫号失败')
  }
}

const checkInVisible = ref(false)
const selectedQueueItem = ref<QueueItem | null>(null)
const checkInForm = ref({
  height: '',
  weight: '',
  systolicBp: '',
  diastolicBp: '',
  neckCircumference: ''
})

const computedBmi = computed(() => {
  const h = parseFloat(checkInForm.value.height)
  const w = parseFloat(checkInForm.value.weight)
  if (h > 0 && w > 0) {
    return (w / ((h / 100) * (h / 100))).toFixed(1)
  }
  return ''
})

async function openCheckInDialog(item: QueueItem) {
  selectedQueueItem.value = item
  checkInForm.value = {
    height: '',
    weight: '',
    systolicBp: '',
    diastolicBp: '',
    neckCircumference: ''
  }
  try {
    const res: any = await request.get(`/api/admin/appointments/${item.id}/pre-exam`)
    if (res.code === 200 && res.data) {
      checkInForm.value = {
        height: res.data.height !== null && res.data.height !== undefined ? String(res.data.height) : '',
        weight: res.data.weight !== null && res.data.weight !== undefined ? String(res.data.weight) : '',
        systolicBp: res.data.systolic_bp !== null && res.data.systolic_bp !== undefined ? String(res.data.systolic_bp) : '',
        diastolicBp: res.data.diastolic_bp !== null && res.data.diastolic_bp !== undefined ? String(res.data.diastolic_bp) : '',
        neckCircumference: res.data.neck_circumference !== null && res.data.neck_circumference !== undefined ? String(res.data.neck_circumference) : ''
      }
    }
  } catch (error) {
    console.error(error)
  }
  checkInVisible.value = true
}

function closeCheckInDialog() {
  checkInVisible.value = false
  selectedQueueItem.value = null
}

async function handleCheckInSkip() {
  if (!selectedQueueItem.value) return
  try {
    await request.put(`/api/admin/appointments/${selectedQueueItem.value.id}`, { status: 'confirmed' })
    MessagePlugin.success(`患者 ${selectedQueueItem.value.patientName} 签到成功（已跳过体征录入）`)
    checkInVisible.value = false
    fetchAppointments()
  } catch (error) {
    console.error(error)
    MessagePlugin.error('签到失败')
  }
}

async function handleCheckInSubmit() {
  if (!selectedQueueItem.value) return
  const { height, weight, systolicBp, diastolicBp, neckCircumference } = checkInForm.value
  if (!height || !weight) {
    MessagePlugin.warning('请填写身高和体重')
    return
  }
  try {
    await request.post(`/api/admin/appointments/${selectedQueueItem.value.id}/pre-exam`, {
      height: parseFloat(height),
      weight: parseFloat(weight),
      systolicBp: systolicBp ? parseInt(systolicBp) : null,
      diastolicBp: diastolicBp ? parseInt(diastolicBp) : null,
      neckCircumference: neckCircumference ? parseFloat(neckCircumference) : null,
      bmi: computedBmi.value ? parseFloat(computedBmi.value) : null
    })
    await request.put(`/api/admin/appointments/${selectedQueueItem.value.id}`, { status: 'confirmed' })
    MessagePlugin.success(`患者 ${selectedQueueItem.value.patientName} 签到与预检体征录入成功`)
    checkInVisible.value = false
    fetchAppointments()
  } catch (error) {
    console.error(error)
    MessagePlugin.error('签到保存失败')
  }
}

// Start treatment (sign-in triage)
const startTreatment = (item: QueueItem) => {
  openCheckInDialog(item)
}

// Complete treatment
const completeTreatment = async (item: QueueItem) => {
  try {
    await request.put(`/api/admin/appointments/${item.id}`, { status: 'completed' })
    MessagePlugin.success(`患者 ${item.patientName} 诊疗已完成`)
    fetchAppointments()
  } catch (error) {
    console.error(error)
  }
}

// Cashier Checkout dialog state & actions inside queue console
const checkoutVisible = ref(false)
const checkoutLoading = ref(false)
const checkoutSuccess = ref(false)
const orderResult = ref<any>(null)
const nativePayInfo = ref<any>(null)
const miniPayOrderNo = ref('')
const micropayAuthCode = ref('')
const payWaiting = ref(false)
const appointmentCharge = ref<InstanceType<typeof AppointmentChargeDialog>>()
const cashierSession = createCashierSession(request)
const checkoutFlow = createCheckoutLifecycle(() => `${router.currentRoute.value.fullPath}:${selectedQueueItem.value?.id || ''}`)

const deliveryType = ref<string>('offline_direct')
const shippingReceiver = ref<string>('')
const shippingPhone = ref<string>('')
const shippingAddressStr = ref<string>('')

const productOptions = ref<CheckoutProduct[]>([])

const billingItems = ref<BillingItem[]>([])
const discountAmount = ref<number>(0)
const payMethod = ref<string>('wechat_native')
const fulfillmentTechnicianId = ref<string>('')
const hasDeviceBillingItem = computed(() => billingItems.value.some(item =>
  productOptions.value.some(product => String(product.id) === String(item.product_id) && product.category === 'device')
))
watch(hasDeviceBillingItem, (hasDevice) => {
  if (!hasDevice) fulfillmentTechnicianId.value = ''
})

const totalAmount = computed(() => {
  return billingItems.value.reduce((sum, item) => sum + (item.price * item.quantity), 0)
})

const payableAmount = computed(() => {
  const diff = totalAmount.value - discountAmount.value
  return diff > 0 ? diff : 0
})

function addBillingItem() {
  const prod = findCheckoutProduct(productOptions.value)
  if (!prod) {
    MessagePlugin.warning('暂无可添加的上架商品')
    return
  }
  billingItems.value.push(createBillingItem(prod))
}

function removeBillingItem(idx: number) {
  billingItems.value.splice(idx, 1)
}

function onProductChange(idx: number, prodId: string) {
  const prod = productOptions.value.find(p => p.id === prodId)
  if (prod) {
    billingItems.value[idx] = createBillingItem(prod, { quantity: billingItems.value[idx].quantity })
  }
}

watch(deliveryType, (newVal) => {
  if (newVal === 'online') {
    const freightProduct = findCheckoutProduct(productOptions.value, '运费')
    if (!freightProduct) {
      MessagePlugin.warning('商品管理中暂无上架运费项目，请先配置后再选择快递邮寄')
      deliveryType.value = 'offline_direct'
      return
    }
    const exists = billingItems.value.some(item => item.product_id === freightProduct.id)
    if (!exists) {
      billingItems.value.push(createBillingItem(freightProduct))
    }
  } else {
    const freightProduct = findCheckoutProduct(productOptions.value, '运费')
    const idx = billingItems.value.findIndex(item => item.product_id === freightProduct?.id || item.product_name.includes('运费'))
    if (idx !== -1) {
      billingItems.value.splice(idx, 1)
    }
  }
})

const fetchProducts = async () => {
  try {
    productOptions.value = await fetchCheckoutProducts(request)
  } catch (error) {
    console.error('获取商品列表失败:', error)
    MessagePlugin.error('获取商品列表失败')
  }
}

async function openCheckoutDialog(item: QueueItem) {
  if (!(['order:add', 'order:view'].every(hasPermission))) return
  selectedQueueItem.value = item
  if (item.status === 'pending_payment') {
    await appointmentCharge.value?.open(item.id)
    return
  }
  const attempt = checkoutFlow.begin()
  cashierSession.reset()
  checkoutSuccess.value = false
  checkoutLoading.value = true
  if (productOptions.value.length === 0) await fetchProducts()
  try {
    if (!checkoutFlow.isCurrent(attempt)) return
    const items = await appointmentBillingItems(request, productOptions.value, item.id)
    if (!checkoutFlow.isCurrent(attempt)) return
    billingItems.value = items
  } catch (error: any) {
    if (checkoutFlow.isCurrent(attempt)) MessagePlugin.error(error.message || '获取预约收费信息失败')
    return
  } finally {
    if (checkoutFlow.isCurrent(attempt)) checkoutLoading.value = false
  }
  selectedQueueItem.value = item
  discountAmount.value = 0
  payMethod.value = 'wechat_native'
  fulfillmentTechnicianId.value = ''
  checkoutSuccess.value = false
  orderResult.value = null
  nativePayInfo.value = null
  micropayAuthCode.value = ''
  payWaiting.value = false
  
  deliveryType.value = 'offline_direct'
  shippingReceiver.value = ''
  shippingPhone.value = ''
  shippingAddressStr.value = ''
  
  checkoutVisible.value = true
}

function closeCheckoutDialog() {
  if (checkoutSuccess.value) {
    MessagePlugin.warning('请点击底部“完成”关闭收款凭证')
    checkoutVisible.value = true
    return
  }
  checkoutVisible.value = false
  selectedQueueItem.value = null
  stopPayPolling()
}

function stopPayPolling() {
  checkoutFlow.invalidate()
}

function leaveCheckout() {
  stopPayPolling()
  checkoutLoading.value = false
  checkoutVisible.value = false
}
onBeforeRouteLeave(leaveCheckout)
onBeforeRouteUpdate(leaveCheckout)

async function markCheckoutPaid(receipt: any, attempt: CheckoutAttempt | null, isActive = () => checkoutFlow.isCurrent(attempt)) {
  if (!isActive() || String(receipt.orderId) !== attempt?.orderId) return
  receipt = await confirmedCashierReceipt(request, receipt)
  if (!isActive()) return
  checkoutFlow.stopPolling()
  nativePayInfo.value = null
  payWaiting.value = false
  orderResult.value = createCheckoutReceiptResult(receipt)
  checkoutSuccess.value = true
  MessagePlugin.success('收款成功')
}

function startPayPolling(orderId: number | string, receipt: any, attempt: CheckoutAttempt | null) {
  if (!checkoutFlow.isCurrent(attempt) || attempt.orderId !== String(orderId)) return
  payWaiting.value = true
  checkoutFlow.poll(attempt, async isActive => {
    try {
      const status = await getAdminPayStatus(orderId)
      if (!isActive()) return
      if (['cancelled', 'refund_pending', 'refunding', 'refunded'].includes(status.status)) {
        checkoutFlow.stopPolling()
        payWaiting.value = false
        MessagePlugin.warning('订单已关闭或进入退款，请核对原订单')
        return
      }
      if (isPaidStatus(status.status)) {
        await markCheckoutPaid(Object.assign({}, receipt, { payAt: status.payAt }), attempt, isActive)
      }
    } catch (error) {
      if (isActive()) console.error('查询支付状态失败:', error)
    }
  })
}

function closePaidCheckout() {
  if (!checkoutSuccess.value || !orderResult.value || checkoutLoading.value) return
  const attempt = checkoutFlow.capture()
  if (!checkoutFlow.isCurrent(attempt) || String(orderResult.value.orderId) !== attempt?.orderId) return
  checkoutFlow.invalidate()
  checkoutVisible.value = false
  checkoutSuccess.value = false
  orderResult.value = null
  selectedQueueItem.value = null
}


function goToEmr(item: QueueItem) {
  router.push({ path: `/appointment/emr/${item.id}`, query: buildRouteNavigationQuery(route) })
}

function handlePrintInvoice() {
  window.print()
}

async function submitCheckout() {
  if (checkoutLoading.value) return
  const attempt = checkoutFlow.capture()
  if (!checkoutFlow.isCurrent(attempt)) return
  const authCode = micropayAuthCode.value.trim()
  if (!selectedQueueItem.value) return
  if (billingItems.value.length === 0) {
    MessagePlugin.warning('结账明细不能为空')
    return
  }
  if (deliveryType.value !== 'offline_direct') {
    if (!shippingReceiver.value || !shippingReceiver.value.trim()) {
      MessagePlugin.warning('请填写联系人/收件人姓名')
      return
    }
    if (!shippingPhone.value || !shippingPhone.value.trim()) {
      MessagePlugin.warning('请填写联系电话')
      return
    }
    if (!/^1\d{10}$/.test(shippingPhone.value.trim())) {
      MessagePlugin.warning('请输入有效的11位手机号码')
      return
    }
  }
  if (deliveryType.value === 'online' && (!shippingAddressStr.value || !shippingAddressStr.value.trim())) {
    MessagePlugin.warning('请填写详细收货地址')
    return
  }
  checkoutLoading.value = true
  try {
    let orderType = 'offline'
    let orderStatus = 'paid'
    let shipAddr: any = null

    if (deliveryType.value === 'online') {
      orderType = 'online'
      orderStatus = 'shipping'
      shipAddr = {
        receiver: shippingReceiver.value,
        phone: shippingPhone.value,
        detail: shippingAddressStr.value,
        deliveryMethod: 'online'
      }
    } else if (deliveryType.value === 'offline_pending') {
      orderType = 'offline'
      orderStatus = 'processing'
      shipAddr = {
        receiver: shippingReceiver.value,
        phone: shippingPhone.value,
        detail: '缺货登记（待货通知自提）',
        deliveryMethod: 'pickup_pending'
      }
    } else {
      orderType = 'offline'
      orderStatus = 'paid'
      shipAddr = {
        receiver: shippingReceiver.value,
        phone: shippingPhone.value,
        detail: '到店自提',
        deliveryMethod: 'pickup'
      }
    }

    const payload = {
      patient_id: parseInt(selectedQueueItem.value.patientId, 10),
      items: serializeBillingItems(billingItems.value),
      pay_amount: payableAmount.value,
      discount_amount: discountAmount.value,
      pay_method: payMethod.value,
      payment_confirmed: ['cash', 'bank'].includes(payMethod.value),
      technician_id: hasDeviceBillingItem.value && fulfillmentTechnicianId.value ? Number(fulfillmentTechnicianId.value) : undefined,
      appointment_id: Number(selectedQueueItem.value.id),
      type: orderType,
      status: orderStatus,
      shipping_address: shipAddr
    }
    if (['cash', 'bank'].includes(payMethod.value) && !window.confirm('请确认已实际收到款项。此操作仅登记人工收款，不会发起微信支付。')) return
    const res: any = await cashierSession.submit(payload)
    if (!checkoutFlow.isCurrent(attempt)) return
    if (res.code === 200) {
      if (!checkoutFlow.bindOrder(attempt, res.data.order_id)) return
      const receipt = res.data.receipt
      if (payload.pay_method === 'wechat') {
        miniPayOrderNo.value = res.data.order_no
        startPayPolling(res.data.order_id, receipt, attempt)
        MessagePlugin.success('待支付订单已生成，请用户在小程序「我的订单」中支付')
      } else if (payload.pay_method === 'wechat_native') {
        const payInfo = await createNativePay(res.data.order_id)
        if (!checkoutFlow.isCurrent(attempt)) return
        if (payInfo.paid) {
          await markCheckoutPaid(receipt, attempt)
        } else {
          nativePayInfo.value = payInfo
          startPayPolling(res.data.order_id, Object.assign({}, receipt, { payMethod: '微信扫码支付' }), attempt)
          MessagePlugin.info('请患者使用微信扫码完成支付')
        }
      } else if (payload.pay_method === 'wechat_micropay') {
        if (!micropayAuthCode.value.trim()) {
          MessagePlugin.warning('请先扫描或输入患者微信付款码')
          return
        }
        const payInfo = await submitMicropay(res.data.order_id, authCode)
        if (!checkoutFlow.isCurrent(attempt)) return
        if (payInfo.tradeState === 'SUCCESS') {
          await markCheckoutPaid(receipt, attempt)
        } else {
          startPayPolling(res.data.order_id, Object.assign({}, receipt, { payMethod: '微信付款码支付' }), attempt)
          MessagePlugin.info('支付处理中，请等待患者确认')
        }
      } else {
        await markCheckoutPaid(receipt, attempt)
      }
    }
  } catch (error) {
    console.error(error)
    if (checkoutFlow.isCurrent(attempt)) MessagePlugin.error('结算收费失败')
  } finally {
    if (checkoutFlow.isCurrent(attempt)) checkoutLoading.value = false
  }
}

// Move patient down the queue (顺延)
const delayPatient = async (item: QueueItem) => {
  try {
    await request.post(`/api/admin/appointments/${item.id}/postpone`)
    MessagePlugin.success(`已将 ${item.patientName} 的顺序往后顺延`)
    await fetchAppointments(true)
  } catch (error) {
    console.error(error)
    MessagePlugin.error('顺延操作失败')
  }
}

let timerId: any = null

onMounted(() => {
  fetchStores()
  fetchAppointments()
  timerId = setInterval(() => {
    fetchAppointments(true)
  }, 5000)
})

onUnmounted(() => {
  if (timerId) {
    clearInterval(timerId)
    timerId = null
  }
  stopPayPolling()
})

// Walk-in Registration dialog states & actions
const createApptVisible = ref(false)
const apptSearchQuery = ref('')
const apptSelectedPatient = ref<any>(null)
const apptStore = ref('兴康明·龙岗总店')
const apptDoctor = ref('古堪民 · 主任医师 · 睡眠呼吸科')
const apptStoreId = ref('')
const apptDoctorId = ref('')
const apptDate = ref(getTodayDateString())
const apptSlot = ref('09:30')
const apptVisitType = ref('复诊')
const visitTypeValueMap: Record<string, string> = {
  初诊: 'first',
  复诊: 'followup',
  调整: 'adjust'
}
const apptPromoterId = ref<string | null>(null)
const apptRemarks = ref('')

const apptPatientCreateVisible = ref(false)

function openCreateApptDialog() {
  apptSearchQuery.value = ''
  apptSelectedPatient.value = null
  apptDate.value = getTodayDateString()
  const firstSchedule = schedules.value[0]
  apptStoreId.value = firstSchedule ? String(firstSchedule.store_id) : ''
  apptDoctorId.value = firstSchedule ? String(firstSchedule.doctor_id) : ''
  apptStore.value = firstSchedule?.store_name || ''
  apptDoctor.value = firstSchedule ? `${firstSchedule.doctor_name} · ${firstSchedule.doctor_title || ''} · ${firstSchedule.doctor_specialty || ''}` : ''
  apptSlot.value = '09:30'
  apptVisitType.value = '复诊'
  apptPromoterId.value = null
  apptRemarks.value = ''
  createApptVisible.value = true
}

function closeCreateApptDialog() {
  createApptVisible.value = false
}

async function handlePatientSearch() {
  const q = apptSearchQuery.value.trim()
  if (!q) {
    MessagePlugin.warning('请输入患者姓名或手机号搜索')
    return
  }
  try {
    const res: any = await request.get(`/api/admin/patients?search=${q}`)
    if (res.data && res.data.length > 0) {
      const found = res.data[0]
      apptSelectedPatient.value = {
        id: found.id.toString(),
        name: found.name,
        gender: genderLabel(found.gender),
        phone: found.phone || found.user_phone
      }
      MessagePlugin.success(`已自动选择患者 [${found.name}]`)
    } else {
      MessagePlugin.info('未找到匹配的已有患者，您可以直接点击 “建档” 按钮录入新患者')
    }
  } catch (error) {
    console.error(error)
  }
}

function openNewPatientCreate() {
  apptPatientCreateVisible.value = true
}

function handleNewPatientSuccess(newP: any) {
  apptSelectedPatient.value = {
    id: newP.id.toString(),
    name: newP.name,
    gender: newP.gender,
    phone: newP.phone
  }
  apptPatientCreateVisible.value = false
}

async function handleCreateApptSubmit() {
  if (!apptSelectedPatient.value) {
    MessagePlugin.error('请先选择或建档患者')
    return
  }

  const storeId = Number(apptStoreId.value)
  const doctorId = Number(apptDoctorId.value)
  if (!storeId || !doctorId) {
    MessagePlugin.error('今日暂无可用于现场挂号的医生排班')
    return
  }

  const slotHour = parseInt(apptSlot.value.split(':')[0])
  const period = slotHour < 12 ? 'morning' : 'afternoon'

  try {
    await request.post('/api/admin/appointments', {
      patient_id: parseInt(apptSelectedPatient.value.id),
      store_id: storeId,
      doctor_id: doctorId,
      date: apptDate.value,
      period: period,
      time: apptSlot.value,
      type: visitTypeValueMap[apptVisitType.value] || 'first',
      symptom_desc: apptRemarks.value
    })

    if (apptPromoterId.value) {
      try {
        await request.post(`/api/admin/patients/${apptSelectedPatient.value.id}/bind-promoter`, {
          promoter_user_id: parseInt(apptPromoterId.value)
        })
      } catch (bindErr) {
        console.error('绑定推荐人失败:', bindErr)
      }
    }

    MessagePlugin.success('现场挂号新建预约成功')
    createApptVisible.value = false
    fetchAppointments()
  } catch (error) {
    console.error(error)
    MessagePlugin.error('挂号新建预约失败')
  }
}

// Today's appointments list search & filter
const apptListSearch = ref('')
const filteredTodayAppointments = computed(() => {
  let list = appointments.value
  if (apptListSearch.value) {
    const kw = apptListSearch.value.toLowerCase()
    list = list.filter(a => a.patientName.includes(kw) || a.no.toLowerCase().includes(kw))
  }
  return list
})
</script>

<template>
  <div class="page-container">
    <AppointmentChargeDialog ref="appointmentCharge" @changed="fetchAppointments()" />
    <button
      v-if="isMobile"
      v-permission="'appointment:add'"
      type="button"
      class="mobile-fab"
      aria-label="新建预约"
      @click="router.push('/appointment/create')"
    >
      <AppIcon name="plus" />
    </button>
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">排队分诊控制台</div>
        <div class="page-title-sub">实时呼叫、就诊安排与队列顺延管理</div>
      </div>
      <div style="display: flex; gap: 8px; align-items: center;">
        <button class="btn btn-outline" @click="fetchAppointments()" :disabled="loading">
          <AppIcon name="refresh" />  刷新队列
        </button>
        <button v-permission="'appointment:add'" class="btn btn-primary" @click="router.push({ path: '/appointment/create', query: buildRouteNavigationQuery(route) })"><AppIcon name="plus" />  新建预约</button>
      </div>
    </div>

    <!-- 时段过滤面板 -->
    <div class="panel queue-filter-panel">
      <div v-if="!isMobile" class="doctor-selector-bar" style="border-bottom: none; display: flex; align-items: center; justify-content: space-between; gap: 20px; flex-wrap: wrap;">
        <!-- Left: Time slots Filter Bar exactly like workbench.vue -->
        <div style="flex: 1; min-width: 200px;">
          <div class="time-filter-wrapper" style="margin-bottom: 0; padding-bottom: 0;">
            <div class="filter-tabs">
              <div 
                class="filter-tab" 
                :class="{ active: activeTimeSlot === 'all' }" 
                @click="activeTimeSlot = 'all'"
                style="display: flex; align-items: center;"
              >
                <span>全部</span>
                <span :style="getBadgeStyle(activeTimeSlot === 'all')">
                  {{ allWaitingItems.length }}
                </span>
              </div>
              <div 
                v-for="slot in uniqueTimeSlots" 
                :key="slot" 
                class="filter-tab" 
                :class="{ active: activeTimeSlot === slot }" 
                @click="activeTimeSlot = slot"
                style="display: flex; align-items: center;"
              >
                <span>{{ slot }}</span>
                <span :style="getBadgeStyle(activeTimeSlot === slot)">
                  {{ getSlotCount(slot) }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Right: Search & Store Selector -->
        <div class="selector-right" style="flex-shrink: 0; display: flex; align-items: center; gap: 12px;">
          <t-input
            v-model="searchKeyword"
            name="queue-search-keyword"
            placeholder="搜索医生/门店/患者"
            autocomplete="off"
            clearable
            style="width: 220px;"
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span class="selector-lbl" style="display: inline-flex; align-items: center; gap: 4px;">
              接诊门店：
            </span>
            <select v-model="selectedStore" class="selector-dropdown">
              <option value="all">全部门店</option>
              <option v-for="s in storeOptions" :key="s" :value="s">{{ s }}</option>
            </select>
          </div>
        </div>
      </div>
      <div v-else class="filter-bar">
        <div class="filter-tabs">
          <div
            class="filter-tab"
            :class="{ active: activeTimeSlot === 'all' }"
            @click="activeTimeSlot = 'all'"
            style="display: flex; align-items: center; gap: 4px;"
          >
            <span>全部</span>
            <span :style="getBadgeStyle(activeTimeSlot === 'all')">{{ allWaitingItems.length }}</span>
          </div>
          <div
            v-for="slot in uniqueTimeSlots"
            :key="slot"
            class="filter-tab"
            :class="{ active: activeTimeSlot === slot }"
            @click="activeTimeSlot = slot"
            style="display: flex; align-items: center; gap: 4px;"
          >
            <span>{{ slot }}</span>
            <span :style="getBadgeStyle(activeTimeSlot === slot)">{{ getSlotCount(slot) }}</span>
          </div>
        </div>
        <div class="mobile-search-filter-row">
          <t-input
            v-model="searchKeyword"
            name="queue-search-keyword"
            placeholder="搜索医生/门店/患者"
            autocomplete="off"
            clearable
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
          <button
            type="button"
            class="mobile-filter-toggle-btn"
            :class="{ active: mobileStoreSheetOpen || selectedStore !== 'all' }"
            @click="mobileStoreSheetOpen = true"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
            </svg>
            <span>筛选</span>
            <span v-if="selectedStore !== 'all'" class="mobile-filter-badge">1</span>
          </button>
        </div>
      </div>
    </div>

    <t-drawer
      v-if="isMobile"
      v-model:visible="mobileStoreSheetOpen"
      placement="bottom"
      size="auto"
      :header="false"
      :footer="false"
      class="mobile-sheet-drawer"
    >
      <div class="mobile-filter-sheet">
        <div class="mobile-sheet-handle"></div>
        <div class="mobile-sheet-header">
          <span>选择接诊门店</span>
          <button type="button" class="mobile-sheet-close" aria-label="关闭" @click="mobileStoreSheetOpen = false">×</button>
        </div>
        <div class="mobile-sheet-body">
          <div class="mobile-sheet-chips">
            <button
              type="button"
              class="mobile-sheet-chip"
              :class="{ active: selectedStore === 'all' }"
              @click="selectedStore = 'all'; mobileStoreSheetOpen = false"
            >全部门店</button>
            <button
              v-for="s in storeOptions"
              :key="s"
              type="button"
              class="mobile-sheet-chip"
              :class="{ active: selectedStore === s }"
              @click="selectedStore = s; mobileStoreSheetOpen = false"
            >{{ s }}</button>
          </div>
        </div>
      </div>
    </t-drawer>

    <div v-if="doctorQueues.length === 0" class="empty-state">
      <div style="font-size: 48px; margin-bottom: 16px; display: flex; justify-content: center; align-items: center;">
        <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="#9CA3AF" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
          <line x1="16" y1="2" x2="16" y2="6"></line>
          <line x1="8" y1="2" x2="8" y2="6"></line>
          <line x1="3" y1="10" x2="21" y2="10"></line>
        </svg>
      </div>
      <div style="font-size: 16px; color: #4B5563; font-weight: 500;">今日暂无医生排班</div>
      <div style="font-size: 12px; color: #9CA3AF; margin-top: 8px;">请先在排班管理中配置医生今日排班，排班发布且有预约或登记患者后，数据将在此同步。</div>
    </div>

    <component
      :is="isMobile ? MobilePullList : 'div'"
      v-else
      v-bind="isMobile ? { hasMore: false, itemCount: doctorQueues.length, onRefresh: fetchAppointments, onLoadMore: () => {} } : {}"
    >
      <div class="queue-grid">
      <div v-for="q in doctorQueues" :key="q.doctorId" class="doctor-card">
        <div class="doctor-header">
          <div style="display: flex; align-items: center; gap: 12px;">
            <!-- Doctor Avatar -->
            <div :style="{
              width: '40px',
              height: '40px',
              borderRadius: '50%',
              background: getDoctorAvatarBg(q.doctorId),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '18px',
              color: '#fff',
              fontWeight: '700',
              flexShrink: 0
            }">
              {{ q.doctorName.charAt(0) }}
            </div>
            <div>
              <div class="doc-name">{{ q.doctorName }}</div>
              <div class="doc-sub">{{ q.storeName }} · 睡眠门诊</div>
            </div>
          </div>
          <t-tag theme="primary" size="small">就诊室</t-tag>
        </div>

        <!-- Current Patient -->
        <div class="current-section">
          <div class="section-title"><AppIcon name="volume" />  当前就诊中</div>
          <div v-if="q.current" class="current-patient-card">
            <div class="patient-info">
              <div class="pat-name">{{ q.current.patientName }}</div>
              <div class="pat-time">预约时段: {{ q.current.timeSlot }}</div>
            </div>
            <div class="action-row">
              <t-button v-permission="'queue:call'" size="extra-small" theme="default" variant="outline" @click="callPatient(q.current, q.doctorName)">
                叫号
              </t-button>
              <t-button v-permission="'order:add'" size="extra-small" theme="warning" variant="outline" v-if="(['order:add', 'order:view'].every(hasPermission))" :disabled="Boolean(q.current.cashierOrderId)" @click="openCheckoutDialog(q.current)">
                {{ q.current.cashierOrderId ? (q.current.cashierOrderStatus === 'pending' ? '已有待支付订单' : '已开单') : '额外收费' }}
              </t-button>
            </div>
          </div>
          <div v-else class="no-patient">
            当前无就诊中患者，请呼叫下一位
          </div>
        </div>

        <!-- Waiting List -->
        <div class="waiting-section">
          <div class="section-title"><AppIcon name="clock" /> 候诊队列 ({{ q.waitingList.length }}人)</div>
          <div class="waiting-list">
            <div v-for="(item, idx) in q.waitingList" :key="item.id" class="waiting-item">
              <div class="wait-left">
                <span class="wait-idx">{{ idx + 1 }}</span>
                <div>
                  <div class="wait-name">{{ item.patientName }}</div>
                  <div class="wait-time">{{ item.timeSlot }} · {{ item.status === 'pending' ? '已预约' : (item.status === 'called' ? '已叫号' : '候诊中') }}</div>
                </div>
              </div>
              <div class="wait-right">
                <t-button v-permission="{ any: ['appointment:receive','workbench:receive'] }" v-if="item.status === 'pending'" size="extra-small" theme="warning" variant="outline" @click="startTreatment(item)">
                  签到
                </t-button>
                <t-button v-permission="'queue:call'" v-else size="extra-small" theme="primary" variant="outline" @click="callPatient(item, q.doctorName)">
                  叫号
                </t-button>
                <t-button v-permission="'appointment:postpone'" size="extra-small" theme="default" variant="text" @click="delayPatient(item)">
                  顺延
                </t-button>
              </div>
            </div>
            <div v-if="q.waitingList.length === 0" class="no-waiting">
              队列为空
            </div>
          </div>
        </div>
      </div>
      </div>
    </component>
    <!-- 签到预检体征录入弹窗 -->
    <t-dialog
      v-model:visible="checkInVisible"
      header="到店签到 & 预检体征录入"
      width="480px"
      :footer="null"
      @cancel="closeCheckInDialog"
    >
      <div class="dialog-body-form" style="padding: 10px 0;">
        <div class="form-group" style="margin-bottom: 12px; display: flex; flex-direction: column; gap: 6px;">
          <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">患者姓名</label>
          <input type="text" class="form-control" :value="selectedQueueItem?.patientName" disabled style="background-color: #F3F4F6; width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
        </div>
        <div class="checkin-vitals-grid" style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px;">
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">身高 (cm) <span class="required" style="color: #EF4444;">*</span></label>
            <input type="number" class="form-control" v-model="checkInForm.height" placeholder="如 175" style="width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
          </div>
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">体重 (kg) <span class="required" style="color: #EF4444;">*</span></label>
            <input type="number" class="form-control" v-model="checkInForm.weight" placeholder="如 70" style="width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
          </div>
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">收缩压 (mmHg)</label>
            <input type="number" class="form-control" v-model="checkInForm.systolicBp" placeholder="如 120" style="width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
          </div>
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">舒张压 (mmHg)</label>
            <input type="number" class="form-control" v-model="checkInForm.diastolicBp" placeholder="如 80" style="width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
          </div>
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">颈围 (cm)</label>
            <input type="number" class="form-control" v-model="checkInForm.neckCircumference" placeholder="如 38" style="width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
          </div>
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">BMI</label>
            <input type="text" class="form-control" :value="computedBmi" disabled placeholder="自动计算" style="background-color: #F3F4F6; width: 100%; height: 36px; padding: 8px 12px; border: 1px solid #D1D5DB; border-radius: 8px; box-sizing: border-box; outline: none;">
          </div>
        </div>
        <!-- Custom Footer -->
        <div class="checkin-dialog-footer" style="margin-top: 20px; display: flex; gap: 8px; justify-content: flex-end; border-top: 1px solid #E5E7EB; padding-top: 16px;">
          <t-button variant="outline" theme="default" @click="closeCheckInDialog">取消</t-button>
          <t-button v-permission="{ any: ['appointment:checkin','queue:checkin'] }" variant="outline" theme="warning" @click="handleCheckInSkip">跳过录入直接签到</t-button>
          <t-button v-permission="'appointment:preexam'" theme="primary" @click="handleCheckInSubmit">确认签到</t-button>
        </div>
      </div>
    </t-dialog>

    <!-- 收银结算弹窗 -->
    <t-dialog
      v-model:visible="checkoutVisible"
      header="门诊额外收费"
      width="540px"
      :footer="false"
      @close="closeCheckoutDialog"
    >
      <div v-if="checkoutSuccess" style="display: flex; flex-direction: column; align-items: center; padding: 10px 0;">
        <div class="invoice-box" style="width: 100%; background: #FCFCFA; border: 1px solid #E5E7EB; border-radius: 8px; padding: 20px; font-family: monospace;">
          <div style="font-size: 16px; font-weight: bold; text-align: center; margin-bottom: 10px; color: #000;">兴康明诊所 · 收费凭证</div>
          <div style="text-align: center; color: #9CA3AF; margin: 6px 0;">================================</div>
          <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;"><span>交易单号:</span> <span>{{ orderResult?.orderNo }}</span></div>
          <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;"><span>结账客户:</span> <span>{{ orderResult?.patientName }}</span></div>
          <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;"><span>交易时间:</span> <span>{{ orderResult?.time }}</span></div>
          <div style="text-align: center; color: #9CA3AF; margin: 6px 0;">--------------------------------</div>
          <div v-for="item in orderResult?.items" :key="item.product_id" style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;">
            <span>{{ item.product_name }} x{{ item.quantity }}</span>
            <span>¥{{ ((item.price * item.quantity) / 100).toFixed(2) }}</span>
          </div>
          <div style="text-align: center; color: #9CA3AF; margin: 6px 0;">--------------------------------</div>
          <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;"><span>总计金额:</span> <span>¥{{ orderResult?.total }}</span></div>
          <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; color: #EF4444;"><span>优惠折扣:</span> <span>-¥{{ orderResult?.discount }}</span></div>
          <div style="display: flex; justify-content: space-between; font-weight: bold; font-size: 14px; color: #000; margin-bottom: 4px;">
            <span>实收金额:</span> <span>¥{{ orderResult?.payable }}</span>
          </div>
          <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;"><span>支付方式:</span> <span>{{ orderResult?.payMethodText }}</span></div>
          <div style="text-align: center; color: #9CA3AF; margin: 6px 0;">================================</div>
          <div style="font-size: 11px; color: #9CA3AF; text-align: center; margin-top: 10px; line-height: 1.4;">
            谢谢惠顾，请妥善保管收款凭证。
          </div>
        </div>
        <div class="mobile-dialog-actions" style="margin-top: 20px; display: flex; gap: 12px;">
          <t-button v-permission="'order:print'" variant="outline" @click="handlePrintInvoice" style="display: inline-flex; align-items: center; gap: 4px;"><AppIcon name="print" /> 打印小票</t-button>
          <t-button theme="primary" @click="closePaidCheckout">完成</t-button>
        </div>
      </div>

      <div v-else class="dialog-body-form" style="padding: 10px 0;">
        <div style="margin-bottom: 16px; font-size: 14px; color: #374151;">
          正在为患者 <strong>{{ selectedQueueItem?.patientName }}</strong> 开立收费结算账单：
        </div>

        <!-- Checkout Items Table -->
        <table class="billing-table" style="width: 100%; border-collapse: collapse; margin-bottom: 16px;">
          <thead>
            <tr style="background: #F9FAFB; border-bottom: 1px solid #E5E7EB; text-align: left; font-size: 12px; color: #4B5563;">
              <th style="padding: 8px;">项目/商品名称</th>
              <th style="padding: 8px; width: 100px;">单价</th>
              <th style="padding: 8px; width: 60px;">数量</th>
              <th style="padding: 8px; width: 50px;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(item, idx) in billingItems" :key="idx" style="border-bottom: 1px solid #F3F4F6; font-size: 13px;">
              <td style="padding: 8px;">
                <select 
                  v-model="item.product_id" 
                  class="form-control" 
                  style="height: 30px; font-size: 12px; padding: 0 8px;"
                  @change="onProductChange(idx, item.product_id)"
                >
                  <option v-for="p in productOptions" :key="p.id" :value="p.id">
                    {{ p.name }}
                  </option>
                </select>
              </td>
              <td style="padding: 8px;">
                <div style="display: flex; align-items: center; gap: 4px;">
                  <span>¥</span>
                  <input
                    :value="item._priceText ?? (item.price / 100).toFixed(2)"
                    type="number"
                    class="form-control"
                    style="height: 30px; padding: 2px 6px; text-align: right; width: 84px;"
                    min="0"
                    step="0.01"
                    aria-label="商品单价"
                    @input="updateBillingItemPriceInput(item, ($event.target as HTMLInputElement).value)"
                    @blur="commitBillingItemPrice(item)"
                  >
                </div>
                <div style="font-size: 11px; color: #9CA3AF; margin-top: 2px;">原价 ¥{{ ((item.original_price ?? item.price) / 100).toFixed(2) }}</div>
              </td>
              <td style="padding: 8px;">
                <input v-model="item.quantity" type="number" class="form-control" style="height: 30px; padding: 2px 6px; text-align: center;" min="1">
              </td>
              <td style="padding: 8px;">
                <button class="btn-text-del" @click="removeBillingItem(idx)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>

        <button class="btn-add-item" style="margin-bottom: 16px;" @click="addBillingItem"><AppIcon name="plus" />  添加诊疗费/项目/药品</button>

        <!-- Discount & Delivery selector -->
        <div class="checkout-discount-delivery" style="display: flex; gap: 16px; margin-bottom: 16px;">
          <div class="form-group" style="flex: 1;">
            <label class="form-label">卡券折扣金额 (元)</label>
            <t-input-number v-model="discountAmount" :min="0" :step="1000" :format="(val: string | number) => `¥${(Number(val) / 100).toFixed(2)}`" style="width: 100%;" />
          </div>
          <div class="form-group" style="flex: 1;">
            <label class="form-label">配送/交付方式</label>
            <t-select v-model="deliveryType" :options="[
              { label: '现场自提', value: 'offline_direct' },
              { label: '到店自取 (缺货)', value: 'offline_pending' },
              { label: '快递邮寄 (邮寄)', value: 'online' }
            ]" />
          </div>
        </div>

        <!-- Shipping Address Form -->
        <div v-if="deliveryType === 'online'" style="background: #F9FAFB; padding: 12px; border-radius: 8px; border: 1px solid #E5E7EB; margin-bottom: 16px; display: flex; flex-direction: column; gap: 8px;">
          <div style="font-weight: 700; font-size: 12px; color: #374151;"><AppIcon name="truck" />  快递收货地址</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" style="font-size: 11px;">收件人</label>
              <t-input v-model="shippingReceiver" size="small" placeholder="姓名" />
            </div>
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" style="font-size: 11px;">手机号</label>
              <t-input v-model="shippingPhone" size="small" placeholder="手机号" />
            </div>
          </div>
          <div class="form-group" style="margin-bottom: 0;">
            <label class="form-label" style="font-size: 11px;">详细地址</label>
            <t-input v-model="shippingAddressStr" size="small" placeholder="请输入详细省市区县及门牌号" />
          </div>
        </div>

        <!-- Pickup Info Form -->
        <div v-if="deliveryType === 'offline_pending'" style="background: #FFFBEB; padding: 12px; border-radius: 8px; border: 1px solid #FCD34D; margin-bottom: 16px; display: flex; flex-direction: column; gap: 6px;">
          <div style="font-weight: 700; font-size: 12px; color: #D97706;"><AppIcon name="pickup" />  缺货自提预订</div>
          <div style="font-size: 11px; color: #B45309; line-height: 1.4;">
            货到后系统将通过微信推送通知该患者到店自提。
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" style="font-size: 11px; color: #B45309;">通知人</label>
              <t-input v-model="shippingReceiver" size="small" placeholder="姓名" />
            </div>
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" style="font-size: 11px; color: #B45309;">通知手机号</label>
              <t-input v-model="shippingPhone" size="small" placeholder="手机号" />
            </div>
          </div>
        </div>

        <!-- Payment Settings Summary Block -->
        <div style="background: #F9FAFB; padding: 14px; border-radius: 8px; margin-bottom: 20px;">
          <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: #4B5563;">
            <span>项目总额：</span>
            <span>¥{{ (totalAmount / 100).toFixed(2) }}</span>
          </div>
          <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: #4B5563;">
            <span>优惠折扣：</span>
            <span>- ¥{{ (discountAmount / 100).toFixed(2) }}</span>
          </div>
          <div style="display: flex; justify-content: space-between; font-size: 15px; font-weight: 700; color: #111827; border-top: 1px dashed #D1D5DB; padding-top: 8px;">
            <span>应付金额：</span>
            <span style="color: #EF4444;">¥{{ (payableAmount / 100).toFixed(2) }}</span>
          </div>
        </div>

        <!-- Payment Method -->
        <div style="margin-bottom: 24px;">
          <div style="font-weight: 600; font-size: 13px; margin-bottom: 8px; color: #374151;">支付方式</div>
          <div style="display: flex; gap: 12px; flex-wrap: wrap;">
            <label class="pay-method-label" :class="{ active: payMethod === 'cash' }">
                <input v-model="payMethod" type="radio" value="cash" style="display: none;">
                现金支付
              </label>
              <label class="pay-method-label" :class="{ active: payMethod === 'wechat' }">
                <input v-model="payMethod" type="radio" value="wechat" style="display: none;">
                小程序支付
              </label>
              <label class="pay-method-label" :class="{ active: payMethod === 'wechat_native' }">
                <input v-model="payMethod" type="radio" value="wechat_native" style="display: none;">
                微信扫码支付
              </label>
            </div>
          <div v-if="payMethod === 'wechat' && miniPayOrderNo && payWaiting" style="margin: 12px 0; overflow-wrap: anywhere;">小程序待支付订单：{{ miniPayOrderNo }}</div>
          <TechnicianSelect v-if="checkoutVisible && hasDeviceBillingItem && hasPermission('order:view')" v-model="fulfillmentTechnicianId" />
          <div v-if="nativePayInfo" style="margin-top: 14px; text-align: center; padding: 14px; border: 1px solid #E5E7EB; border-radius: 8px;">
            <QRCode v-if="nativePayInfo.codeUrl" :value="nativePayInfo.codeUrl" :size="220" type="svg" style="margin: 0 auto;" aria-label="微信支付二维码" />
            <div style="font-size: 13px; color: #374151; margin-top: 8px;">请患者使用微信扫码支付</div>
            <div style="font-size: 12px; color: #6B7280; margin-top: 4px;">订单号：{{ nativePayInfo.orderNo }}</div>
          </div>
          <div v-if="payWaiting" style="margin-top: 10px; font-size: 13px; color: #2563EB;">正在等待微信支付结果...</div>
        </div>

        <div class="mobile-dialog-actions" style="display: flex; justify-content: flex-end; gap: 10px;">
          <t-button theme="default" @click="closeCheckoutDialog">取消</t-button>
          <t-button v-permission="'order:add'" theme="primary" :loading="checkoutLoading" :disabled="payWaiting" @click="submitCheckout">{{ payMethod === 'wechat' ? '生成待支付订单' : '确认支付收款' }} · ¥{{ (payableAmount / 100).toFixed(2) }}</t-button>
        </div>
      </div>
    </t-dialog>
  </div>
</template>

<style scoped>
.empty-state {
  background: #FFFFFF;
  border-radius: 12px;
  padding: 60px 20px;
  text-align: center;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
}
.queue-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 20px;
}
.doctor-card {
  background: #FFFFFF;
  border-radius: 12px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
  overflow: hidden;
  border: 1px solid #E5E7EB;
  display: flex;
  flex-direction: column;
}
.doctor-header {
  padding: 16px;
  background: #F9FAFB;
  border-bottom: 1px solid #E5E7EB;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.doc-name {
  font-size: 16px;
  font-weight: 700;
  color: #1F2937;
}
.doc-sub {
  font-size: 12px;
  color: #6B7280;
  margin-top: 2px;
}
.current-section {
  padding: 16px;
  border-bottom: 1px solid #E5E7EB;
  background: #EEF4FF;
}
.section-title {
  font-size: 12px;
  font-weight: 600;
  color: #4B5563;
  margin-bottom: 10px;
  text-transform: uppercase;
}
.current-patient-card {
  background: #FFFFFF;
  border-radius: 8px;
  padding: 12px;
  border: 1px solid #BFDBFE;
  box-shadow: 0 2px 4px rgba(59, 107, 245, 0.05);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.patient-info {
  margin-bottom: 0;
}
.pat-name {
  font-size: 16px;
  font-weight: 700;
  color: #1F2937;
}
.pat-time {
  font-size: 12px;
  color: #4B5563;
  margin-top: 2px;
}
.action-row {
  display: flex;
  gap: 8px;
}
.no-patient {
  background: #FFFFFF;
  border-radius: 8px;
  padding: 16px;
  text-align: center;
  color: #9CA3AF;
  font-size: 12px;
  border: 1px dashed #D1D5DB;
}
.waiting-section {
  padding: 16px;
  flex: 1;
}
.waiting-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 320px;
  overflow-y: auto;
}
.waiting-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px;
  background: #F9FAFB;
  border-radius: 6px;
  border: 1px solid #E5E7EB;
}
.wait-left {
  display: flex;
  align-items: center;
  gap: 12px;
}
.wait-idx {
  font-size: 14px;
  font-weight: 700;
  color: #9CA3AF;
  background: #E5E7EB;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.wait-name {
  font-size: 14px;
  font-weight: 600;
  color: #1F2937;
}
.wait-time {
  font-size: 11px;
  color: #6B7280;
}
.wait-right {
  display: flex;
  gap: 4px;
  align-items: center;
}
.no-waiting {
  text-align: center;
  color: #9CA3AF;
  font-size: 12px;
  padding: 20px 0;
}

.dialog-body-form {
  padding: 12px 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-label {
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}

.required {
  color: #EF4444;
  margin-left: 2px;
}

.form-control {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  font-size: 13px;
  color: #1F2937;
  outline: none;
  background: #fff;
  transition: all 150ms ease;
  height: 36px;
  box-sizing: border-box;
}

.form-control:focus {
  border-color: var(--primary-500, #3B6BF5);
  box-shadow: 0 0 0 2px rgba(59, 107, 245, 0.1);
}

.pay-method-label {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s ease-in-out;
  user-select: none;
}
.pay-method-label.active {
  border-color: var(--primary-500);
  background: var(--primary-50);
  color: var(--primary-600);
  font-weight: 600;
}

.btn-add-item {
  width: 100%;
  height: 36px;
  background: #FFF;
  border: 1px dashed var(--primary-400);
  color: var(--primary-600);
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease-in-out;
}
.btn-add-item:hover {
  background: var(--primary-50);
}

.btn-text-del {
  background: transparent;
  border: none;
  color: #EF4444;
  font-size: 12px;
  cursor: pointer;
  padding: 0;
  font-weight: 500;
}
.btn-text-del:hover {
  text-decoration: underline;
}

/* Selector and Filter tab styles matching workbench.vue */
.doctor-selector-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
}

.selector-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.selector-lbl {
  font-size: 14px;
  font-weight: 600;
  color: #374151;
}

.selector-right :deep(.t-input) {
  height: 32px;
  border-radius: 8px;
  border-color: #D1D5DB;
}

.selector-dropdown {
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid #D1D5DB;
  font-size: 13px;
  outline: none;
  background: #FFF;
  cursor: pointer;
  color: #374151;
  font-weight: 500;
  box-sizing: border-box;
}

.time-filter-wrapper {
  overflow-x: auto;
  white-space: nowrap;
  width: 100%;
  margin-bottom: 0px;
  padding-bottom: 6px;
  -webkit-overflow-scrolling: touch;
}

.time-filter-wrapper::-webkit-scrollbar {
  height: 4px;
}

.time-filter-wrapper::-webkit-scrollbar-track {
  background: #F3F4F6;
  border-radius: 2px;
}

.time-filter-wrapper::-webkit-scrollbar-thumb {
  background: #D1D5DB;
  border-radius: 2px;
}

.time-filter-wrapper::-webkit-scrollbar-thumb:hover {
  background: #9CA3AF;
}

.time-filter-wrapper .filter-tabs {
  display: inline-flex;
  flex-wrap: nowrap;
  gap: 0;
}

.time-filter-wrapper .filter-tab {
  flex-shrink: 0;
  white-space: nowrap;
}

@media (max-width: 768px) {
  .queue-filter-panel {
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
    padding: 0 !important;
    overflow: visible !important;
  }
  .queue-filter-panel .doctor-selector-bar {
    padding: 0 !important;
    flex-direction: column !important;
    align-items: stretch !important;
    gap: 12px !important;
  }
  .queue-filter-panel .time-filter-wrapper {
    width: 100% !important;
    min-width: 0 !important;
    padding-bottom: 0 !important;
  }
  .queue-filter-panel .time-filter-wrapper .filter-tabs {
    display: flex !important;
    width: 100% !important;
    box-sizing: border-box !important;
  }
  .queue-filter-panel .mobile-search-filter-row {
    width: 100% !important;
  }
  .queue-filter-panel .filter-bar {
    padding: 0 !important;
  }
  .queue-grid {
    grid-template-columns: 1fr !important;
    gap: 12px;
  }
  .doctor-card {
    border-radius: 14px;
  }
  .doctor-header {
    padding: 12px 14px;
  }
  .doc-name {
    font-size: 15px;
  }
  .current-section {
    padding: 12px 14px;
  }
  .section-title {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }
  .current-patient-card {
    padding: 10px 12px;
    gap: 8px;
    flex-wrap: wrap;
  }
  .pat-name {
    font-size: 14px;
  }
  .no-patient {
    padding: 10px 12px;
    border-radius: 8px;
  }
  .waiting-section {
    padding: 12px 14px;
  }
  .waiting-list {
    gap: 8px;
    max-height: none;
  }
  .waiting-item {
    padding: 10px 12px;
    border-radius: 8px;
    gap: 10px;
  }
  .wait-left {
    gap: 10px;
    min-width: 0;
    flex: 1;
  }
  .wait-idx {
    width: 22px;
    height: 22px;
    font-size: 12px;
    flex-shrink: 0;
  }
  .wait-name {
    font-size: 14px;
    line-height: 1.3;
  }
  .wait-time {
    font-size: 12px;
    margin-top: 2px;
  }
  .wait-right {
    gap: 6px;
    flex-shrink: 0;
  }
  .wait-right :deep(.t-button),
  .action-row :deep(.t-button) {
    height: 28px;
    padding: 0 10px;
    font-size: 12px;
  }
  .no-waiting {
    padding: 12px 0;
  }
}
</style>
