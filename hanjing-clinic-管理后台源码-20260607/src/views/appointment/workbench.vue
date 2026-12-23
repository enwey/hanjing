<script setup lang="ts">
import { genderLabel, genderValue } from '@/utils/gender'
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
import MobilePullList from '@/components/MobilePullList.vue'
import { useIsMobile } from '@/composables/useIsMobile'

const { isMobile } = useIsMobile()
async function handleMobileRefresh() {
  await fetchAppointments()
}
const mobileSelectorSheetOpen = ref(false)
const mobileCurrentSelectorLabel = computed(() => {
  const storeName = selectedStoreId.value === 'all'
    ? '全部门店'
    : (storeList.value.find(s => String(s.id) === selectedStoreId.value)?.name || '全部门店')
  const doc = doctorsList.value.find(d => String(d.id) === selectedDoctorId.value)
  return doc ? `${storeName} · ${doc.name}` : storeName
})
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
  type BillingItem,
  type CheckoutProduct
} from '@/utils/checkoutProducts'
import TechnicianSelect from '@/components/TechnicianSelect.vue'
import { createNativePay, getAdminPayStatus, isPaidStatus, submitMicropay } from '@/utils/wechatCashier'
import { speakMandarin } from '@/utils/speech'

const router = useRouter()
const route = useRoute()

const getTodayDateString = () => {
  const nowInShanghai = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }))
  const y = nowInShanghai.getFullYear()
  const m = String(nowInShanghai.getMonth() + 1).padStart(2, '0')
  const d = String(nowInShanghai.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const getAvatarColor = (name: string) => {
  if (!name) return '#3B6BF5'
  const colors = ['#3B6BF5', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899']
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash)
  }
  return colors[Math.abs(hash) % colors.length]
}

const appointmentTypeMap: Record<string, string> = {
  first: '初诊',
  followup: '复诊',
  adjust: '调整'
}

const formatAppointmentType = (type?: string) => {
  const key = String(type || '').trim()
  return appointmentTypeMap[key] || '门诊预约'
}

interface QueueItem {
  medicalHistory?: string;
  allergyHistory?: string;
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
  status: string; // pending, confirmed (waiting/arrived), completed (done)
  pre_exam?: {
    height?: number;
    weight?: number;
    systolic_bp?: number;
    diastolic_bp?: number;
    neck_circumference?: number;
    bmi?: number;
  };
  gender?: string;
  age?: number;
  type?: string;
  source?: string;
  cashierOrderId?: number | null;
  cashierOrderNo?: string;
  cashierOrderStatus?: string;
  consultFee?: number;
  depositAmount?: number;
  originalIndex?: number;
  postponeCount?: number;
  storeId?: string;
}

const appointments = ref<QueueItem[]>([])
const doctorsList = ref<any[]>([])

const userInfo = (() => {
  const raw = localStorage.getItem('user_info')
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
})()

const selectedDoctorId = ref<string>(userInfo.doctor_id ? String(userInfo.doctor_id) : (localStorage.getItem('workbench_selected_doctor_id') || ''))
const loading = ref(false)
const activeTimeSlot = ref(localStorage.getItem('workbench_active_time_slot') || 'all')
const rightPaneTab = ref('waiting') // waiting, completed

const storeList = ref<any[]>([])
const selectedStoreId = ref<string>(userInfo.doctor_id ? (userInfo.store_id ? String(userInfo.store_id) : 'all') : (localStorage.getItem('workbench_selected_store_id') || 'all'))

const fetchStores = async () => {
  try {
    const res: any = await request.get('/api/admin/appointments/options/stores')
    if (res.code === 200) {
      storeList.value = res.data
    }
  } catch (error) {
    console.error('获取门店数据失败:', error)
  }
}

// Fetch all doctors to populate selector
const fetchDoctors = async () => {
  try {
    const url = selectedStoreId.value === 'all'
      ? '/api/admin/appointments/options/doctors'
      : `/api/admin/appointments/options/doctors?store_id=${selectedStoreId.value}`
    const res: any = await request.get(url)
    if (res.code === 200) {
      doctorsList.value = res.data
      if (userInfo.doctor_id) {
        selectedDoctorId.value = String(userInfo.doctor_id)
      } else if (doctorsList.value.length > 0) {
        const exists = doctorsList.value.some(d => d.id.toString() === selectedDoctorId.value)
        if (!exists) {
          selectedDoctorId.value = doctorsList.value[0].id.toString()
        }
      } else {
        selectedDoctorId.value = ''
      }
    }
  } catch (error) {
    console.error('获取医生数据失败:', error)
  }
}

watch(selectedStoreId, async (newVal) => {
  localStorage.setItem('workbench_selected_store_id', newVal)
  activeTimeSlot.value = 'all'
  await fetchDoctors()
})

watch(selectedDoctorId, (newVal) => {
  localStorage.setItem('workbench_selected_doctor_id', newVal)
})

watch(activeTimeSlot, (newVal) => {
  localStorage.setItem('workbench_active_time_slot', newVal)
})

// Fetch queue appointments
const fetchAppointments = async (isSilent = false) => {
  if (!isSilent) loading.value = true
  try {
    const todayStr = getTodayDateString()
    const res: any = await request.get(`/api/admin/appointments?date=${todayStr}`)
    const mapped = res.data.map((item: any, index: number) => ({
      id: item.id.toString(),
      patientId: item.patient_id.toString(),
      no: item.appointment_no,
      patientName: item.patient_name,
      phone: item.patient_phone,
      doctorName: item.doctor_name,
      doctorId: item.doctor_id.toString(),
      storeName: item.store_name,
      storeId: item.store_id.toString(),
      timeSlot: item.appointment_time,
      symptom: item.symptom_desc || '无主诉描述',
      status: item.status,
      pre_exam: item.pre_exam || null,
      gender: genderLabel(item.patient_gender),
      age: item.patient_age,
      type: formatAppointmentType(item.type),
      source: item.source === 'mini_app' ? '小程序' : item.source === 'telephone' ? '电话' : '现场',
      consultFee: item.consult_fee || 0,
      depositAmount: item.deposit_amount || 0,
      originalIndex: index,
      postponeCount: item.postpone_count || 0,
      cashierOrderId: item.cashier_order_id || null,
      cashierOrderNo: item.cashier_order_no || '',
      cashierOrderStatus: item.cashier_order_status || ''
    }))

    // For each appointment, fetch its pre-exam vitals if confirmed, checked_in or completed
    for (const appt of mapped) {
      if (appt.status === 'confirmed' || appt.status === 'called' || appt.status === 'checked_in' || appt.status === 'completed') {
        try {
          const preRes: any = await request.get(`/api/admin/appointments/${appt.id}`)
          if (preRes.code === 200 && preRes.data) {
            if (preRes.data.pre_exam) {
              appt.pre_exam = preRes.data.pre_exam
            }
            appt.medicalHistory = preRes.data.patient_medical_history
            appt.allergyHistory = preRes.data.patient_allergy_history
          }
        } catch (e) {
          // ignore
        }
      }
    }
    appointments.value = mapped
  } catch (error) {
    console.error(error)
    if (!isSilent) MessagePlugin.error('获取排队队列数据失败')
  } finally {
    if (!isSilent) loading.value = false
  }
}

const navigateToCreateAppointment = () => {
  const query: any = buildRouteNavigationQuery(route)
  if (selectedStoreId.value && selectedStoreId.value !== 'all') {
    query.store_id = selectedStoreId.value
  }
  if (selectedDoctorId.value) {
    query.doctor_id = selectedDoctorId.value
  }
  router.push({ path: '/appointment/create', query })
}

let timerId: any = null

onMounted(async () => {
  await fetchStores()
  await fetchDoctors()
  await fetchAppointments()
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

// Current selected doctor object
const currentDoctor = computed(() => {
  return doctorsList.value.find(d => d.id.toString() === selectedDoctorId.value) || null
})

// Current store name
const currentStoreName = computed(() => {
  const found = appointments.value.find(a => a.doctorId === selectedDoctorId.value)
  return found ? found.storeName : '龙岗总店'
})

// Extract all unique time slots for filtering
const uniqueTimeSlots = computed(() => {
  const slots = new Set<string>()
  appointments.value.forEach(item => {
    if (item.doctorId === selectedDoctorId.value && !['completed', 'checked_in', 'pending_payment', 'cancelled', 'no_show'].includes(item.status) && item.timeSlot) {
      if (selectedStoreId.value === 'all' || item.storeId === selectedStoreId.value) {
        slots.add(item.timeSlot)
      }
    }
  })
  return Array.from(slots).sort()
})

const allWaitingItems = computed(() => {
  return appointments.value.filter(item => 
    item.doctorId === selectedDoctorId.value && 
    !['completed', 'checked_in', 'pending_payment', 'cancelled', 'no_show'].includes(item.status) &&
    (selectedStoreId.value === 'all' || item.storeId === selectedStoreId.value)
  )
})

function getSlotCount(slot: string) {
  return allWaitingItems.value.filter(item => item.timeSlot === slot).length
}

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

// Doctor's active treating patient (last checked_in patient)
const currentPatient = computed(() => {
  return appointments.value.find(item => 
    item.doctorId === selectedDoctorId.value && 
    item.status === 'checked_in' &&
    (selectedStoreId.value === 'all' || item.storeId === selectedStoreId.value)
  ) || null
})

// Doctor's waiting queue (excluding the active currentPatient)
const waitingQueue = computed(() => {
  const list = appointments.value.filter(item => {
    if (item.doctorId !== selectedDoctorId.value) return false
    if (['completed', 'checked_in', 'pending_payment', 'cancelled', 'no_show'].includes(item.status)) return false
    if (selectedStoreId.value !== 'all' && item.storeId !== selectedStoreId.value) return false
    return true
  })
  
  // Sort list based on database postpone Count and originalIndex
  list.sort((a, b) => {
    const aPostpone = a.postponeCount || 0
    const bPostpone = b.postponeCount || 0
    if (aPostpone !== bPostpone) {
      return aPostpone - bPostpone
    }
    const aIndex = a.originalIndex !== undefined ? a.originalIndex : 999999
    const bIndex = b.originalIndex !== undefined ? b.originalIndex : 999999
    return aIndex - bIndex
  })
  
  if (activeTimeSlot.value !== 'all') {
    return list.filter(item => item.timeSlot === activeTimeSlot.value)
  }
  return list
})

// Doctor's completed queue for today
const completedQueue = computed(() => {
  return appointments.value.filter(item => 
    item.doctorId === selectedDoctorId.value && 
    item.status === 'completed' &&
    (selectedStoreId.value === 'all' || item.storeId === selectedStoreId.value)
  )
})

// Call patient voice broadcast
const callPatient = (patientName: string, doctorName: string) => {
  const text = `请患者 ${patientName}，到 ${doctorName} 医生诊室就诊。`
  if (speakMandarin(text)) {
    MessagePlugin.success(text)
  } else {
    MessagePlugin.warning('浏览器不支持语音播报，已通过系统弹窗提示')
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
  if (h && w) {
    return (w / ((h / 100) * (h / 100))).toFixed(1)
  }
  return ''
})

const openCheckInDialog = async (item: QueueItem) => {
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

const closeCheckInDialog = () => {
  checkInVisible.value = false
  selectedQueueItem.value = null
}

async function skipPreExamCheckIn(item: QueueItem) {
  await request.put(`/api/admin/appointments/${item.id}`, { status: 'confirmed' })
}

async function handleCheckInSkip() {
  if (!selectedQueueItem.value) return
  try {
    await skipPreExamCheckIn(selectedQueueItem.value)
    MessagePlugin.success(`患者 ${selectedQueueItem.value.patientName} 签到成功（已跳过体征录入）`)
    checkInVisible.value = false
    await fetchAppointments()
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
    await fetchAppointments()
  } catch (error) {
    console.error(error)
    MessagePlugin.error('签到保存失败')
  }
}

// Click '叫号' button: voice broadcast only, update status to 'called'
const triggerCallOnly = async (item: QueueItem) => {
  // Voice call broadcast
  callPatient(item.patientName, item.doctorName)

  try {
    // Update status to 'called' in backend
    await request.put(`/api/admin/appointments/${item.id}`, { status: 'called' })
    fetchAppointments()
  } catch (error) {
    console.error('叫号状态更新失败:', error)
    MessagePlugin.error('叫号失败')
  }
}

// Click '接诊' button: move to room, update status to 'checked_in'
const consultingId = ref('')
const triggerConsultOnly = async (item: QueueItem) => {
  if (consultingId.value) return
  consultingId.value = item.id
  try {
    // If there is already a checked_in patient, change their status back to 'confirmed'
    const prevCheckedIn = appointments.value.find(
      a => a.doctorId === selectedDoctorId.value && a.status === 'checked_in' && a.id !== item.id
    )
    if (prevCheckedIn) {
      await request.put(`/api/admin/appointments/${prevCheckedIn.id}`, { status: 'confirmed' })
    }

    // Update status to checked_in (就诊中)
    await request.put(`/api/admin/appointments/${item.id}`, { status: 'checked_in' })
    MessagePlugin.success(`已接诊患者 [${item.patientName}]，进入诊室`)
    await fetchAppointments()
  } catch (error) {
    console.error('接诊状态更新失败:', error)
    MessagePlugin.error('接诊失败')
    await fetchAppointments()
  } finally {
    consultingId.value = ''
  }
}

// Move patient down the queue (顺延)
const delayPatient = (item: QueueItem) => {
  const index = appointments.value.findIndex(a => a.id === item.id)
  if (index !== -1) {
    const [moved] = appointments.value.splice(index, 1)
    appointments.value.push(moved)
    MessagePlugin.success(`已将 ${item.patientName} 的就诊顺序顺延至末尾`)
  }
}

// Complete treatment & billing dialog states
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

function formatWearingHours(value: unknown) {
  const amount = Number(value)
  if (!Number.isFinite(amount)) {
    return '--'
  }
  return (amount / 60).toFixed(1)
}

function formatWearingPainScore(value: unknown) {
  const amount = Number(value)
  if (!Number.isFinite(amount)) {
    return '--'
  }
  return amount.toFixed(1)
}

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
  nativePayInfo.value = null
  micropayAuthCode.value = ''
  payWaiting.value = false
  checkoutSuccess.value = false
  orderResult.value = null
  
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
  await fetchAppointments()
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


const addBillingItem = () => {
  const product = findCheckoutProduct(productOptions.value)
  if (!product) {
    MessagePlugin.warning('暂无可添加的上架商品')
    return
  }
  billingItems.value.push(createBillingItem(product))
}

const removeBillingItem = (idx: number) => {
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

const patientDiagnostics = ref<any>(null)
watch(currentPatient, async (newVal) => {
  if (newVal && hasPermission('medical_record:view')) {
    try {
      const res: any = await request.get(`/api/admin/patients/${newVal.patientId}/sleep-diagnostics`)
      if (res.code === 200) {
        patientDiagnostics.value = res.data
      }
    } catch (e) {
      patientDiagnostics.value = null
    }
  } else {
    patientDiagnostics.value = null
  }
}, { immediate: true })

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
    let shipAddr = null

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
          MessagePlugin.info('请让患者扫码支付，系统会自动刷新支付结果')
        }
      } else if (payload.pay_method === 'wechat_micropay') {
        if (!micropayAuthCode.value.trim()) {
          MessagePlugin.warning('请扫描或输入患者微信付款码')
          return
        }
        const payInfo = await submitMicropay(res.data.order_id, authCode)
        if (!checkoutFlow.isCurrent(attempt)) return
        if (payInfo.tradeState === 'SUCCESS' || payInfo.paid) {
          await markCheckoutPaid(receipt, attempt)
        } else {
          startPayPolling(res.data.order_id, Object.assign({}, receipt, { payMethod: '微信付款码支付' }), attempt)
          MessagePlugin.info('付款处理中，请稍候')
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

function handlePrintInvoice() {
  window.print()
}

function goToEmr(item: QueueItem) {
  router.push({ path: `/appointment/emr/${item.id}`, query: buildRouteNavigationQuery(route) })
}

// Walk-in Registration states & actions
const createApptVisible = ref(false)
const apptSearchQuery = ref('')
const apptSelectedPatient = ref<any>(null)
const apptStore = ref('兴康明·龙岗总店')
const apptDate = ref(getTodayDateString())
const apptSlot = ref('09:00 - 09:30')
const apptVisitType = ref('复诊')
const visitTypeValueMap: Record<string, string> = {
  初诊: 'first',
  复诊: 'followup',
  调整: 'adjust'
}
const apptRemarks = ref('')
const apptPatientCreateVisible = ref(false)

function openCreateApptDialog() {
  apptSearchQuery.value = ''
  apptSelectedPatient.value = null
  apptDate.value = getTodayDateString()
  apptSlot.value = '09:00 - 09:30'
  apptVisitType.value = '复诊'
  apptRemarks.value = ''
  createApptVisible.value = true
}

async function handleApptSearch() {
  const q = apptSearchQuery.value.trim()
  if (!q) {
    MessagePlugin.warning('请输入搜索关键词')
    return
  }
  try {
    const res: any = await request.get(`/api/admin/patients?search=${q}`)
    if (res.data && res.data.length > 0) {
      apptSelectedPatient.value = res.data[0]
      MessagePlugin.success(`已匹配患者: ${apptSelectedPatient.value.name}`)
    } else {
      MessagePlugin.info('未找到匹配患者，可点击下方“新患者建档”')
    }
  } catch (e) {
    console.error(e)
  }
}

function handleApptNewPatient() {
  apptPatientCreateVisible.value = true
}

function handleApptPatientCreated(newP: any) {
  apptSelectedPatient.value = {
    id: newP.id,
    name: newP.name,
    phone: newP.phone,
    gender: genderValue(newP.gender),
    age: newP.age
  }
  MessagePlugin.success(`新患者 ${newP.name} 建档并选择成功`)
}

async function submitCreateAppt() {
  if (!apptSelectedPatient.value) {
    MessagePlugin.warning('请选择就诊患者')
    return
  }
  if (!selectedDoctorId.value) {
    MessagePlugin.warning('请选择接诊医生')
    return
  }
  try {
    const slotTime = apptSlot.value.replace(/\s+/g, '') // e.g. "09:00-09:30"
    const slotHour = parseInt(slotTime.split(':')[0], 10)
    const period = slotHour < 12 ? 'morning' : 'afternoon'
    const scheduleRes: any = await request.get('/api/admin/appointments/options/schedules', {
      params: {
        doctor_id: selectedDoctorId.value,
        date: apptDate.value
      }
    })
    const schedule = (scheduleRes.data || []).find((item: any) => item.period === period)
    if (!schedule) {
      MessagePlugin.warning('该医生当天没有对应时段排班，不能现场挂号')
      return
    }
    const payload = {
      patient_id: parseInt(apptSelectedPatient.value.id, 10),
      store_id: schedule.store_id,
      doctor_id: parseInt(selectedDoctorId.value, 10),
      date: apptDate.value,
      period,
      time: slotTime,
      type: visitTypeValueMap[apptVisitType.value] || 'first',
      symptom_desc: apptRemarks.value
    }
    await request.post('/api/admin/appointments', payload)
    MessagePlugin.success('现场挂号及排队登记成功！')
    createApptVisible.value = false
    await fetchAppointments()
  } catch (error) {
    console.error(error)
    MessagePlugin.error('挂号登记失败')
  }
}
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
      @click="navigateToCreateAppointment"
    >
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
    </button>
    <!-- Header Selector Bar -->
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">医生专属接诊工作台</div>
        <div class="page-title-sub">独立诊室呼叫、体征查阅、病历处方录入与费用结算</div>
      </div>
      <div style="display: flex; gap: 8px; align-items: center;">
        <button class="btn btn-outline" @click="fetchAppointments()" :disabled="loading">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10"></polyline>
            <polyline points="1 20 1 14 7 14"></polyline>
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
          </svg>刷新队列
        </button>
        <button v-permission="'appointment:add'" class="btn btn-primary" @click="navigateToCreateAppointment">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>新建预约
        </button>
      </div>
    </div>

    <!-- Doctor selector workbench bar -->
    <div class="panel">
      <div v-if="!isMobile" class="doctor-selector-bar" style="display: flex; justify-content: flex-end; align-items: center; gap: 16px; flex-wrap: wrap;">
        <!-- Store Selector -->
        <div class="selector-left" style="display: flex; align-items: center; gap: 8px;">
          <span class="selector-lbl">接诊门店：</span>
          <select v-model="selectedStoreId" class="selector-dropdown" @change="activeTimeSlot = 'all'" :disabled="!!userInfo.doctor_id">
            <option value="all">全部门店</option>
            <option v-for="s in storeList" :key="s.id" :value="s.id.toString()">
              {{ s.name }}
            </option>
          </select>
        </div>

        <!-- Doctor Selector -->
        <div class="selector-left" style="display: flex; align-items: center; gap: 8px;">
          <span class="selector-lbl">当前接诊诊室：</span>
          <select v-model="selectedDoctorId" class="selector-dropdown" @change="activeTimeSlot = 'all'" :disabled="!!userInfo.doctor_id">
            <option v-for="d in doctorsList" :key="d.id" :value="d.id.toString()">
              {{ d.name }} · {{ d.title }} ({{ d.specialty }})
            </option>
          </select>
        </div>
      </div>
      <div v-else class="mobile-search-filter-row">
        <button
          type="button"
          class="mobile-filter-toggle-btn"
          style="flex: 1; min-width: 0; width: 100%; height: 36px; justify-content: space-between; padding: 0 14px; overflow: hidden;"
          :class="{ active: selectedStoreId !== 'all' }"
          @click="mobileSelectorSheetOpen = true"
        >
          <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">{{ mobileCurrentSelectorLabel }}</span>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink: 0;">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>
    </div>

    <t-drawer
      v-if="isMobile"
      v-model:visible="mobileSelectorSheetOpen"
      placement="bottom"
      size="auto"
      :header="false"
      :footer="false"
      class="mobile-sheet-drawer"
    >
      <div class="mobile-filter-sheet">
        <div class="mobile-sheet-handle"></div>
        <div class="mobile-sheet-header">
          <span>切换门店与诊室</span>
          <button type="button" class="mobile-sheet-close" aria-label="关闭" @click="mobileSelectorSheetOpen = false">×</button>
        </div>
        <div class="mobile-sheet-body">
          <div>
            <div class="mobile-sheet-section-title">接诊门店</div>
            <div class="mobile-sheet-chips">
              <button
                type="button"
                class="mobile-sheet-chip"
                :class="{ active: selectedStoreId === 'all' }"
                :disabled="!!userInfo.doctor_id"
                @click="selectedStoreId = 'all'; activeTimeSlot = 'all'"
              >全部门店</button>
              <button
                v-for="s in storeList"
                :key="s.id"
                type="button"
                class="mobile-sheet-chip"
                :class="{ active: selectedStoreId === s.id.toString() }"
                :disabled="!!userInfo.doctor_id"
                @click="selectedStoreId = s.id.toString(); activeTimeSlot = 'all'"
              >{{ s.name }}</button>
            </div>
          </div>
          <div>
            <div class="mobile-sheet-section-title">接诊诊室</div>
            <div class="mobile-sheet-chips">
              <button
                v-for="d in doctorsList"
                :key="d.id"
                type="button"
                class="mobile-sheet-chip"
                :class="{ active: selectedDoctorId === d.id.toString() }"
                :disabled="!!userInfo.doctor_id"
                @click="selectedDoctorId = d.id.toString(); activeTimeSlot = 'all'"
              >{{ d.name }} · {{ d.title }}</button>
            </div>
          </div>
        </div>
        <div class="mobile-sheet-footer">
          <button type="button" class="mobile-sheet-btn confirm" @click="mobileSelectorSheetOpen = false">完成</button>
        </div>
      </div>
    </t-drawer>

    <!-- Main Workspace Layout -->
    <div class="workbench-layout">
      <!-- Left Panel: Currently Treating Patient -->
      <div class="workbench-left panel">
        <div class="pane-header">
          <div class="pane-title" style="display: flex; align-items: center; gap: 6px;">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path>
            </svg>
            <span>当前诊室就诊中</span>
          </div>
          <span v-if="currentPatient" class="status-tag green">就诊中</span>
          <span v-else class="status-tag gray">空闲</span>
        </div>

        <div v-if="currentPatient" class="active-patient-card">
          <!-- Vitals Header -->
          <div class="patient-main-info" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
            <div style="display: flex; align-items: center; gap: 16px;">
              <t-avatar size="50px" :style="{ background: getAvatarColor(currentPatient.patientName), fontSize:'20px', fontWeight: '700', color: '#FFF' }">
                {{ currentPatient.patientName.slice(0, 1) }}
              </t-avatar>
              <div>
                <div style="display: flex; align-items: center; gap: 8px;">
                  <span class="active-pat-name">{{ currentPatient.patientName }}</span>
                  <span style="font-size: 11px; color: #3B82F6; background: #EFF6FF; padding: 1px 6px; border-radius: 4px; font-weight: 600; line-height: 1.4;">{{ currentPatient.gender }}</span>
                  <span style="font-size: 11px; color: #3B82F6; background: #EFF6FF; padding: 1px 6px; border-radius: 4px; font-weight: 600; line-height: 1.4;">{{ currentPatient.age }}岁</span>
                  <span style="font-size: 11px; color: #D97706; background: #FFF3E0; padding: 1px 6px; border-radius: 4px; font-weight: 600; line-height: 1.4;">{{ currentPatient.type }}</span>
                </div>
                <div style="font-size: 13px; color: #6B7280; margin-top: 4px;">
                  {{ currentPatient.timeSlot }} 预约挂号 · {{ currentPatient.phone }}
                </div>
              </div>
            </div>
            <div class="patient-main-actions" style="display: flex; gap: 8px; flex-shrink: 0;">
              <t-button v-permission="'medical_record:view'" size="extra-small" theme="primary" variant="outline" @click="goToEmr(currentPatient)">
                开始看诊
              </t-button>
              <t-button v-permission="'order:add'" size="extra-small" theme="warning" variant="outline" v-if="(['order:add', 'order:view'].every(hasPermission))" :disabled="Boolean(currentPatient.cashierOrderId)" @click="openCheckoutDialog(currentPatient)">
                {{ currentPatient.cashierOrderId ? (currentPatient.cashierOrderStatus === 'pending' ? '已有待支付订单' : '已开单') : '额外收费' }}
              </t-button>
              <t-button v-permission="'queue:call'" size="extra-small" theme="default" variant="outline" @click="callPatient(currentPatient.patientName, currentPatient.doctorName)">
                叫号
              </t-button>
            </div>
          </div>

          <!-- Pre-exam Vitals -->
          <div class="vitals-section">
            <div class="section-sub-title" style="display: flex; align-items: center; gap: 6px;">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4.8 3h14.4"></path>
                <path d="M4.8 3v4.8c0 4.8 7.2 4.8 7.2 9.6v1.8"></path>
                <path d="M19.2 3v4.8c0 3.6-3.6 4.8-4.8 6.4"></path>
                <circle cx="12" cy="21" r="2"></circle>
              </svg>
              <span>预检体征数据</span>
            </div>
            
            <div v-if="currentPatient.pre_exam" class="vitals-grid">
              <div class="vital-item">
                <span class="vital-lbl">身高</span>
                <span class="vital-val">{{ currentPatient.pre_exam.height }} cm</span>
              </div>
              <div class="vital-item">
                <span class="vital-lbl">体重</span>
                <span class="vital-val">{{ currentPatient.pre_exam.weight }} kg</span>
              </div>
              <div class="vital-item">
                <span class="vital-lbl">收缩压 (高压)</span>
                <span class="vital-val">{{ currentPatient.pre_exam.systolic_bp || '--' }} mmHg</span>
              </div>
              <div class="vital-item">
                <span class="vital-lbl">舒张压 (低压)</span>
                <span class="vital-val">{{ currentPatient.pre_exam.diastolic_bp || '--' }} mmHg</span>
              </div>
              <div class="vital-item">
                <span class="vital-lbl">颈围</span>
                <span class="vital-val">{{ currentPatient.pre_exam.neck_circumference || '--' }} cm</span>
              </div>
              <div class="vital-item">
                <span class="vital-lbl">BMI 指数</span>
                <span class="vital-val text-blue">{{ currentPatient.pre_exam.bmi || '--' }}</span>
              </div>
            </div>
            <div v-else class="vitals-empty" style="display: flex; align-items: center; gap: 6px;">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#D97706" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                <line x1="12" y1="9" x2="12" y2="13"></line>
                <line x1="12" y1="17" x2="12.01" y2="17"></line>
              </svg>
              <span>该患者尚未录入身高、血压等预检体征信息，建议点击右侧“签到/录入”完善指标。</span>
            </div>
          </div>

          <!-- Symptoms complaint -->
          <div class="complaint-section">
            <span class="complaint-lbl" style="display: inline-flex; align-items: center; gap: 4px;">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path>
                <rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect>
              </svg>就诊主诉与描述：
            </span>
            <p class="complaint-val">{{ currentPatient.symptom }}</p>
          </div>

          <!-- Sleep Diagnostics & History Section -->
          <div class="diagnostics-section" style="margin-top: 16px; border-top: 1px dashed #E5E7EB; padding-top: 16px;">
            <div class="section-sub-title" style="display: flex; align-items: center; gap: 6px; margin-bottom: 12px; font-weight: 600; color: #111827;">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: #3B82F6;">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                <polyline points="14 2 14 8 20 8"></polyline>
                <line x1="16" y1="13" x2="8" y2="13"></line>
                <line x1="16" y1="17" x2="8" y2="17"></line>
                <polyline points="10 9 9 9 8 9"></polyline>
              </svg>
              <span>诊断参考与筛查数据</span>
            </div>

            <!-- Health History Grid (Allergies & Medical History) -->
            <div class="workbench-history-grid" style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 12px;">
              <div style="background: #FFFBEB; padding: 10px; border-radius: 6px; border-left: 3px solid #F59E0B; text-align: left;">
                <div style="font-size: 11px; color: #B45309; font-weight: 600; margin-bottom: 2px;"><AppIcon name="clipboard" />  既往病史</div>
                <div style="font-size: 12px; color: #D97706; white-space: pre-wrap;">{{ currentPatient.medicalHistory || '暂无既往病史记录' }}</div>
              </div>
              <div style="background: #FEF2F2; padding: 10px; border-radius: 6px; border-left: 3px solid #EF4444; text-align: left;">
                <div style="font-size: 11px; color: #B91C1C; font-weight: 600; margin-bottom: 2px;"><AppIcon name="x-circle" />  药物与过敏史</div>
                <div style="font-size: 12px; color: #DC2626; white-space: pre-wrap;">{{ currentPatient.allergyHistory || '暂无过敏史记录' }}</div>
              </div>
            </div>

            <!-- Sleep & Snore Diagnostics -->
            <div style="background: #F9FAFB; padding: 12px; border-radius: 6px; border: 1px solid #F3F4F6;">
              <div class="workbench-diag-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; text-align: left;">

                <!-- ESS sleepiness -->
                <div style="border-right: 1px solid #E5E7EB; padding-right: 8px;">
                  <div style="font-size: 11px; color: #6B7280; font-weight: 600;">日间嗜睡评估 (ESS)</div>
                  <div v-if="patientDiagnostics?.ess" style="margin-top: 4px;">
                    <span style="font-size: 14px; font-weight: 700; color: #3B82F6;">{{ patientDiagnostics.ess.total_score }}分</span>
                    <span style="font-size: 10px; margin-left: 4px; color: #4B5563; background: #E0F2FE; padding: 1px 4px; border-radius: 3px; font-weight: 500;">{{ patientDiagnostics.ess.risk_level }}</span>
                  </div>
                  <div v-else style="font-size: 12px; color: #9CA3AF; margin-top: 4px;">未评估</div>
                </div>

                <!-- Night Snoring -->
                <div style="border-right: 1px solid #E5E7EB; padding-right: 8px; padding-left: 4px;">
                  <div style="font-size: 11px; color: #6B7280; font-weight: 600;">夜间鼾声评估</div>
                  <div v-if="patientDiagnostics?.snore" style="margin-top: 4px; font-size: 12px; color: #374151;">
                    <div>{{ patientDiagnostics.snore.analysis_version === 2 ? '长静音间隔（非呼吸暂停）' : '暂停事件' }}: <span style="font-weight: 700; color: #EF4444;">{{ patientDiagnostics.snore.apnea_events }}次</span></div>
                    <div style="font-size: 11px; color: #6B7280; margin-top: 1px; line-height: 1.2;">
                      均值{{ patientDiagnostics.snore.avg_decibel }}{{ patientDiagnostics.snore.analysis_version === 2 ? 'dBFS' : 'dB' }} (峰值{{ patientDiagnostics.snore.peak_decibel }}{{ patientDiagnostics.snore.analysis_version === 2 ? 'dBFS' : 'dB' }})
                    </div>
                  </div>
                  <div v-else style="font-size: 12px; color: #9CA3AF; margin-top: 4px;">未评估</div>
                </div>

                <!-- Compliance / Device Wearing -->
                <div style="padding-left: 4px;">
                  <div style="font-size: 11px; color: #6B7280; font-weight: 600;">治疗依从性与疗效</div>
                  <div v-if="patientDiagnostics?.wearing && patientDiagnostics.wearing.total_days > 0" style="margin-top: 4px; font-size: 12px; color: #374151;">
                    <div>累计佩戴: <span style="font-weight: 700; color: #10B981;">{{ patientDiagnostics.wearing.total_days }}天</span></div>
                    <div style="font-size: 11px; color: #6B7280; margin-top: 1px; line-height: 1.2;">
                      均效: {{ formatWearingHours(patientDiagnostics.wearing.avg_duration) }}h (痛感: {{ formatWearingPainScore(patientDiagnostics.wearing.avg_pain_score) }}/10)
                    </div>
                  </div>
                  <div v-else style="font-size: 12px; color: #9CA3AF; margin-top: 4px;">暂无佩戴记录</div>
                </div>

              </div>
            </div>
          </div>


        </div>

        <div v-else class="active-patient-empty">
          <div class="empty-icon" style="color: #9CA3AF; display: flex; justify-content: center; align-items: center; margin-bottom: 16px;">
            <svg viewBox="0 0 24 24" width="64" height="64" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 8h1a4 4 0 0 1 0 8h-1"></path>
              <path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path>
              <line x1="6" y1="1" x2="6" y2="4"></line>
              <line x1="10" y1="1" x2="10" y2="4"></line>
              <line x1="14" y1="1" x2="14" y2="4"></line>
            </svg>
          </div>
          <div class="empty-title">诊室当前空闲中</div>
          <p class="empty-desc">
            目前没有正在就诊中的患者。请从右侧的“候诊队列”中点击“叫号”邀请下一位患者进入诊室就诊。
          </p>
        </div>
      </div>

      <!-- Right Panel: Queue lists with tabs -->
      <div class="workbench-right panel">
        <!-- Pane Tabs -->
        <div class="pane-tabs">
          <div 
            class="pane-tab" 
            :class="{ active: rightPaneTab === 'waiting' }" 
            @click="rightPaneTab = 'waiting'"
            style="display: flex; align-items: center; justify-content: center; gap: 6px;"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
            <span>等待就诊 ({{ waitingQueue.length }}人)</span>
          </div>
          <div 
            class="pane-tab" 
            :class="{ active: rightPaneTab === 'completed' }" 
            @click="rightPaneTab = 'completed'"
            style="display: flex; align-items: center; justify-content: center; gap: 6px;"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
              <polyline points="22 4 12 14.01 9 11.01"></polyline>
            </svg>
            <span>今日已诊 ({{ completedQueue.length }}人)</span>
          </div>
        </div>

        <!-- Tab Content 1: Waiting List -->
        <div v-if="rightPaneTab === 'waiting'" class="queue-tab-content">
          <!-- Time slots Filter Bar -->
          <div v-if="uniqueTimeSlots.length > 0" class="time-filter-wrapper">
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

          <div v-if="!isMobile" class="queue-list">
            <div v-for="(item, idx) in waitingQueue" :key="item.id" class="queue-item-row">
              <div class="queue-item-left" style="display: flex; align-items: center; gap: 8px;">
                <span class="queue-idx" style="width: 20px; text-align: center; font-size: 13px; color: #9CA3AF; font-weight: 500;">{{ idx + 1 }}</span>
                <t-avatar size="32px" :style="{ background: getAvatarColor(item.patientName), fontSize: '12px', fontWeight: '700', color: '#FFF', flexShrink: 0 }">
                  {{ item.patientName.slice(0, 1) }}
                </t-avatar>
                <div style="min-width: 0; overflow: hidden; display: flex; flex-direction: column; text-align: left;">
                  <div class="queue-name font-bold" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.4;">{{ item.patientName }}</div>
                  <div class="queue-meta" style="line-height: 1.2; margin-top: 2px;">
                    {{ item.timeSlot }} · 
                    <span :class="item.status === 'pending' ? 'status-pending' : 'status-arrived'">
                      {{ item.status === 'pending' ? '待报到签到' : (item.status === 'called' ? '已叫号' : '候诊中') }}
                    </span>
                  </div>
                </div>
              </div>
              <div class="queue-item-right">
                <t-button v-permission="{ any: ['appointment:checkin','queue:checkin'] }" v-if="item.status === 'pending'" size="extra-small" theme="warning" variant="outline" :disabled="!!consultingId" @click="openCheckInDialog(item)">
                  签到
                </t-button>
                <template v-else>
                  <t-button v-permission="'queue:call'" size="extra-small" theme="primary" variant="outline" :disabled="!!consultingId" @click="triggerCallOnly(item)">
                    叫号
                  </t-button>
                </template>
                <t-button v-permission="{ any: ['appointment:receive','workbench:receive'] }" size="extra-small" theme="success" variant="outline" :loading="consultingId === item.id" :disabled="!!consultingId && consultingId !== item.id" @click="triggerConsultOnly(item)">
                  接诊
                </t-button>
                <t-button v-permission="'appointment:postpone'" size="extra-small" theme="default" variant="text" @click="delayPatient(item)">
                  顺延
                </t-button>
              </div>
            </div>
            
            <div v-if="waitingQueue.length === 0" class="no-queue-state" style="display: flex; align-items: center; justify-content: center; gap: 6px; color: #10B981;">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
                <polyline points="22 4 12 14.01 9 11.01"></polyline>
              </svg>
              <span>候诊队列为空，今日接诊任务完成！</span>
            </div>
          </div>
          <MobilePullList
            v-else
            :has-more="false"
            :item-count="waitingQueue.length"
            :on-refresh="handleMobileRefresh"
            :on-load-more="async () => {}"
          >
            <div class="mobile-card-list">
              <div v-for="(item, idx) in waitingQueue" :key="item.id" class="mobile-card">
                <div class="mobile-card-head">
                  <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                    <span class="workbench-wait-idx">{{ idx + 1 }}</span>
                    <div style="min-width: 0; flex: 1;">
                      <div class="mobile-card-title">{{ item.patientName }}</div>
                      <div class="mobile-card-sub">{{ item.timeSlot }} · {{ item.type || '普通门诊' }}{{ item.phone ? ` · ${item.phone}` : '' }}</div>
                    </div>
                  </div>
                  <span v-if="item.status === 'pending'" class="status-tag gold">待报到签到</span>
                  <span v-else-if="item.status === 'called'" class="status-tag blue">已叫号</span>
                  <span v-else class="status-tag green">候诊中</span>
                </div>
                <div class="mobile-card-actions" @click.stop>
                  <button
                    v-if="item.status === 'pending'"
                    v-permission="{ any: ['appointment:checkin','queue:checkin'] }"
                    type="button"
                    class="btn btn-xs btn-warning"
                    :disabled="!!consultingId"
                    @click="openCheckInDialog(item)"
                  >签到</button>
                  <button
                    v-else
                    v-permission="'queue:call'"
                    type="button"
                    class="btn btn-xs btn-outline"
                    :disabled="!!consultingId"
                    @click="triggerCallOnly(item)"
                  >叫号</button>
                  <button
                    v-permission="{ any: ['appointment:receive','workbench:receive'] }"
                    type="button"
                    class="btn btn-xs btn-primary"
                    :disabled="!!consultingId"
                    @click="triggerConsultOnly(item)"
                  >{{ consultingId === item.id ? '接诊中...' : '接诊' }}</button>
                  <button
                    v-permission="'appointment:postpone'"
                    type="button"
                    class="btn btn-xs btn-outline"
                    @click="delayPatient(item)"
                  >顺延</button>
                </div>
              </div>
              <div v-if="waitingQueue.length === 0" class="mobile-card-empty">候诊队列为空，今日接诊任务完成！</div>
            </div>
          </MobilePullList>
        </div>

        <!-- Tab Content 2: Completed List -->
        <div v-else class="queue-tab-content">
          <div v-if="!isMobile" class="queue-list">
            <div v-for="item in completedQueue" :key="item.id" class="queue-item-row completed">
              <div class="queue-item-left" style="display: flex; align-items: center; gap: 8px;">
                <span class="queue-idx checked" style="width: 20px; text-align: center;"><AppIcon name="check-circle" :size="14" /></span>
                <t-avatar size="32px" :style="{ background: getAvatarColor(item.patientName), fontSize: '12px', fontWeight: '700', color: '#FFF', flexShrink: 0 }">
                  {{ item.patientName.slice(0, 1) }}
                </t-avatar>
                <div style="min-width: 0; overflow: hidden; display: flex; flex-direction: column; text-align: left;">
                  <div class="queue-name font-bold" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.4;">{{ item.patientName }}</div>
                  <div class="queue-meta" style="line-height: 1.2; margin-top: 2px;">已完成就诊 · {{ item.timeSlot }}</div>
                </div>
              </div>
              <div class="queue-item-right">
                <t-button size="extra-small" theme="default" variant="outline" @click="router.push({ path: `/patient/detail/${item.patientId}`, query: buildRouteNavigationQuery(route) })">
                  患者详情
                </t-button>

              </div>
            </div>

            <div v-if="completedQueue.length === 0" class="no-queue-state">
              今日尚未有完成就诊的患者。
            </div>
          </div>
          <MobilePullList
            v-else
            :has-more="false"
            :item-count="completedQueue.length"
            :on-refresh="handleMobileRefresh"
            :on-load-more="async () => {}"
          >
            <div class="mobile-card-list">
              <div
                v-for="item in completedQueue"
                :key="item.id"
                class="mobile-card is-clickable"
                @click="router.push({ path: `/patient/detail/${item.patientId}`, query: buildRouteNavigationQuery(route) })"
              >
                <div class="mobile-card-head">
                  <div style="min-width: 0; flex: 1;">
                    <div class="mobile-card-title">{{ item.patientName }}</div>
                    <div class="mobile-card-sub">{{ item.timeSlot }} · 已完成就诊</div>
                  </div>
                  <span class="status-tag green">已完成</span>
                </div>
              </div>
              <div v-if="completedQueue.length === 0" class="mobile-card-empty">今日尚未有完成就诊的患者</div>
            </div>
          </MobilePullList>
        </div>
      </div>
    </div>

    <!-- 现场挂号/登记弹窗 -->
    <t-dialog
      v-model:visible="createApptVisible"
      header="患者门诊登记与现场挂号"
      width="540px"
      confirm-btn="确认挂号"
      cancel-btn="取消"
      @confirm="submitCreateAppt"
    >
      <div class="dialog-body-form" style="padding: 10px 0;">
        <div class="form-group" style="margin-bottom: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end;">
          <div style="flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 6px;">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">检索就诊患者 <span class="required" style="color: #EF4444;">*</span></label>
            <input v-model="apptSearchQuery" type="text" class="form-control" placeholder="输入患者姓名/手机号检索">
          </div>
          <t-button theme="primary" class="appt-search-btn" style="height: 36px;" @click="handleApptSearch">检索</t-button>
          <t-button v-permission="'patient:add'" theme="default" class="appt-search-btn" style="height: 36px;" @click="handleApptNewPatient">新患者建档</t-button>
        </div>

        <div v-if="apptSelectedPatient" class="matched-patient-box" style="background: #EFF6FF; border: 1px solid #BFDBFE; padding: 12px; border-radius: 8px; margin-bottom: 14px;">
          <div style="font-weight: 600; color: #1E40AF; margin-bottom: 4px;">已选就诊人信息：</div>
          <div style="font-size: 13px; color: #1E40AF;">
            姓名: {{ apptSelectedPatient.name }} · 手机号: {{ apptSelectedPatient.phone }} · 性别: {{ genderLabel(apptSelectedPatient.gender) }} · 年龄: {{ apptSelectedPatient.age }}岁
          </div>
        </div>

        <div class="dialog-two-col-grid">
          <div class="form-group">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">就诊日期</label>
            <input v-model="apptDate" type="date" class="form-control">
          </div>

          <div class="form-group">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">预约类型</label>
            <select v-model="apptVisitType" class="form-control">
              <option>复诊</option>
              <option>初诊</option>
              <option>调整</option>
            </select>
          </div>

          <div class="form-group dialog-col-full">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">挂号时段</label>
            <select v-model="apptSlot" class="form-control">
              <option>09:00 - 09:30</option>
              <option>09:30 - 10:00</option>
              <option>10:00 - 10:30</option>
              <option>10:30 - 11:00</option>
              <option>14:00 - 14:30</option>
              <option>14:30 - 15:00</option>
              <option>15:00 - 15:30</option>
              <option>15:30 - 16:00</option>
            </select>
          </div>

          <div class="form-group dialog-col-full">
            <label class="form-label" style="font-weight: 600; font-size: 13px; color: #374151;">挂号主诉 (选填)</label>
            <textarea v-model="apptRemarks" class="form-control" rows="2" placeholder="请输入患者主诉打鼾、憋气或其他症状描述"></textarea>
          </div>
        </div>
      </div>
    </t-dialog>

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

    <!-- 门诊收费结算收银弹窗 -->
    <t-dialog
      v-model:visible="checkoutVisible"
      header="门诊额外收费"
      width="540px"
      :footer="null"
      @cancel="closeCheckoutDialog"
    >
      <div v-if="selectedQueueItem" class="dialog-body-form" style="padding: 10px 0;">
        <div v-if="!checkoutSuccess">
          <div style="margin-bottom: 16px; font-size: 14px; color: #374151;">
            正在为患者 <strong>{{ selectedQueueItem.patientName }}</strong> 开立收费划扣账单：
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

          <button class="btn-add-item" style="margin-bottom: 16px; display: inline-flex; align-items: center; justify-content: center; gap: 4px;" @click="addBillingItem">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>添加诊疗费/项目/药品
          </button>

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
            <div style="font-weight: 700; font-size: 12px; color: #374151; display: flex; align-items: center; gap: 6px;">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="1" y="3" width="15" height="13"></rect>
                <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                <circle cx="5.5" cy="18.5" r="2.5"></circle>
                <circle cx="18.5" cy="18.5" r="2.5"></circle>
              </svg>
              <span>快递收货地址</span>
            </div>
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
            <div style="font-weight: 700; font-size: 12px; color: #D97706; display: flex; align-items: center; gap: 6px;">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
                <polyline points="9 22 9 12 15 12 15 22"></polyline>
              </svg>
              <span>缺货自提预订</span>
            </div>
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

          <!-- Payment Settings -->
          <div style="background: #F9FAFB; padding: 14px; border-radius: 8px; margin-bottom: 20px;">
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: #4B5563;">
              <span>项目总额：</span>
              <span>¥{{ (totalAmount / 100).toFixed(2) }}</span>
            </div>
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: #4B5563;">
              <span>优惠减免：</span>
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
            <div v-if="payWaiting" style="margin-top: 10px; color: #2563EB; font-size: 12px;">正在等待微信支付结果...</div>
          </div>

          <div class="mobile-dialog-actions" style="display: flex; justify-content: flex-end; gap: 10px;">
            <t-button theme="default" @click="closeCheckoutDialog">取消</t-button>
            <t-button v-permission="'order:add'" theme="primary" :loading="checkoutLoading" :disabled="payWaiting" @click="submitCheckout">{{ payMethod === 'wechat' ? '生成待支付订单' : '确认支付收款' }} · ¥{{ (payableAmount / 100).toFixed(2) }}</t-button>
          </div>
        </div>

        <!-- Checkout Success state -->
        <div v-else style="text-align: center; padding: 20px 0;">
          <div style="color: #22C55E; margin-bottom: 16px; display: flex; justify-content: center; align-items: center;">
            <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
              <polyline points="22 4 12 14.01 9 11.01"></polyline>
            </svg>
          </div>
          <h3 style="font-size: 18px; font-weight: 700; color: #111827; margin: 0 0 8px 0;">收款划扣成功</h3>
          <p style="font-size: 13px; color: #6B7280; margin-bottom: 24px;">
            订单已支付完成，自动标记就诊单，前台小票打印已就绪。
          </p>

          <div style="background: #F9FAFB; padding: 14px; border-radius: 8px; text-align: left; font-size: 13px; color: #4B5563; margin-bottom: 24px; line-height: 1.6;">
            <div><strong>订单编号:</strong> {{ orderResult?.orderNo }}</div>
            <div><strong>结账客户:</strong> {{ orderResult?.patientName }}</div>
            <div><strong>实付金额:</strong> <span style="color: #EF4444; font-weight: 700;">¥{{ orderResult?.payable }}</span></div>
            <div><strong>支付方式:</strong> {{ orderResult?.payMethodText }}</div>
            <div><strong>交易时间:</strong> {{ orderResult?.time }}</div>
          </div>

          <div class="mobile-dialog-actions" style="display: flex; justify-content: center; gap: 10px;">
            <t-button v-permission="'order:print'" theme="primary" variant="outline" @click="handlePrintInvoice" style="display: inline-flex; align-items: center; gap: 4px;">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 6 2 18 2 18 9"></polyline>
                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                <rect x="6" y="14" width="12" height="8"></rect>
              </svg>打印交易小票
            </t-button>
            <t-button theme="default" @click="closePaidCheckout">完成</t-button>
          </div>
        </div>
      </div>
    </t-dialog>

    <!-- Patient Creation Nested Dialog (From Walk-in Dialog) -->
    <PatientCreateDialog
      v-model:visible="apptPatientCreateVisible"
      @success="handleApptPatientCreated"
    />
  </div>
</template>

<style scoped>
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
  transition: border-color 150ms;
}
.selector-dropdown:focus {
  border-color: var(--primary-500);
}

.selector-right {
  display: flex;
  align-items: center;
  font-size: 13px;
  color: #6B7280;
}

.separator {
  margin: 0 10px;
  color: #D1D5DB;
}

.workbench-layout {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 20px;
}

.workbench-left, .workbench-right {
  background: #FFF;
  border: 1px solid #E5E7EB;
  border-radius: 12px;
  padding: 0;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
  min-height: 600px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pane-header {
  padding: 16px;
  background: #F9FAFB;
  border-bottom: 1px solid #E5E7EB;
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0;
}

.pane-title {
  font-size: 16px;
  font-weight: 700;
  color: #1F2937;
}

.status-tag {
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
}

.status-tag.green {
  background: #DCFCE7;
  color: #15803D;
}

.status-tag.gray {
  background: #F3F4F6;
  color: #4B5563;
}

.status-tag.gold {
  background: #FEF3C7;
  color: #D97706;
}

.status-tag.blue {
  background: #EFF6FF;
  color: #2563EB;
}

/* Active Patient Workspace */
.active-patient-card {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 16px;
}

.patient-main-info {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 20px;
}

.avatar-logo {
  width: 50px;
  height: 50px;
  border-radius: 50%;
  background: var(--primary-100);
  color: var(--primary-600);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
  font-weight: 700;
}

.active-pat-name {
  font-size: 18px;
  font-weight: 700;
  color: #111827;
}

.active-pat-sub {
  font-size: 13px;
  color: #6B7280;
  margin-top: 2px;
}

.vitals-section {
  background: #F9FAFB;
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 20px;
  border: 1px solid #E5E7EB;
}

.section-sub-title {
  font-size: 13px;
  font-weight: 600;
  color: #4B5563;
  margin-bottom: 12px;
}

.vitals-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}

.vital-item {
  display: flex;
  flex-direction: column;
  background: #FFF;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid #E5E7EB;
  align-items: center;
}

.vital-lbl {
  font-size: 11px;
  color: #9CA3AF;
  margin-bottom: 2px;
}

.vital-val {
  font-size: 14px;
  font-weight: 700;
  color: #1F2937;
}

.text-blue {
  color: var(--primary-600);
}

.vitals-empty {
  font-size: 12px;
  color: #D97706;
  background: #FFFBEB;
  border: 1px solid #FDE68A;
  padding: 10px;
  border-radius: 6px;
}

.complaint-section {
  background: #F9FAFB;
  border-left: 4px solid var(--primary-400);
  padding: 12px;
  border-radius: 0 8px 8px 0;
  margin-bottom: auto; /* Push buttons to bottom */
}

.complaint-lbl {
  font-size: 12px;
  font-weight: 600;
  color: #4B5563;
}

.complaint-val {
  font-size: 13px;
  color: #6B7280;
  margin-top: 4px;
  line-height: 1.5;
}

.consult-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 24px;
}

.actions-row {
  display: flex;
  gap: 10px;
}

.active-patient-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 40px 20px;
}

.empty-icon {
  font-size: 64px;
  margin-bottom: 16px;
}

.empty-title {
  font-size: 16px;
  font-weight: 700;
  color: #374151;
  margin-bottom: 8px;
}

.empty-desc {
  font-size: 13px;
  color: #9CA3AF;
  max-width: 300px;
  line-height: 1.6;
}

/* Time slots filters */
.time-filter-wrapper {
  overflow-x: auto;
  white-space: nowrap;
  width: 100%;
  margin-bottom: 16px;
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

/* Right Tabs Control */
.pane-tabs {
  display: flex;
  background: #F9FAFB;
  border-bottom: 1px solid #E5E7EB;
  margin-bottom: 0;
}

.pane-tab {
  flex: 1;
  text-align: center;
  padding: 16px 0;
  font-size: 14px;
  font-weight: 600;
  color: #6B7280;
  cursor: pointer;
  border-bottom: 3px solid transparent;
  transition: all 0.15s ease-in-out;
}
.pane-tab.active {
  color: var(--primary-500);
  border-bottom-color: var(--primary-500);
  background: #FFFFFF;
}

.queue-tab-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: hidden;
  padding: 16px;
}

.queue-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  max-height: 400px;
  padding-right: 4px;
}

.queue-item-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px;
  background: #F9FAFB;
  border: 1px solid #E5E7EB;
  border-radius: 6px;
  transition: all 0.15s ease-in-out;
}
.queue-item-row:hover {
  border-color: var(--primary-300);
  background: #FFF;
}

.queue-item-row.completed {
  background: #F0FDF4;
  border-color: #BBF7D0;
}

.queue-item-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.queue-idx {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: #E5E7EB;
  color: #9CA3AF;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 700;
}

.queue-idx.checked {
  background: #DCFCE7;
  color: #15803D;
}

.queue-name {
  font-size: 14px;
  font-weight: 600;
  color: #1F2937;
}

.queue-meta {
  font-size: 11px;
  color: #9CA3AF;
  margin-top: 2px;
}

.status-pending {
  color: #D97706;
  font-weight: 500;
}

.status-arrived {
  color: var(--primary-600);
  font-weight: 500;
}

.queue-item-right {
  display: flex;
  gap: 6px;
}

.no-queue-state {
  text-align: center;
  padding: 40px 0;
  color: #9CA3AF;
  font-size: 13px;
}

/* Dialog components styles */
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

.form-control {
  width: 100%;
  height: 36px;
  padding: 8px 12px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  box-sizing: border-box;
  font-size: 13px;
  color: #1F2937;
  outline: none;
  background-color: #FFF;
  transition: all 150ms ease;
}
.form-control:focus {
  border-color: var(--primary-500, #3B6BF5);
  box-shadow: 0 0 0 2px rgba(59, 107, 245, 0.1);
}
textarea.form-control {
  height: auto;
  resize: vertical;
  font-family: inherit;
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

@media (max-width: 768px) {
  .workbench-layout {
    grid-template-columns: 1fr !important;
    gap: 12px;
  }
  .workbench-left,
  .workbench-right {
    min-height: auto;
    min-width: 0;
  }
  .workbench-right {
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
    padding: 0 !important;
    gap: 12px;
  }
  .pane-tabs {
    background: #FFFFFF;
    border-radius: 12px;
    border: 1px solid #EEF2F7;
    padding: 4px;
    gap: 4px;
  }
  .pane-tab {
    border-bottom: none !important;
    border-radius: 8px;
    padding: 9px 8px !important;
    background: transparent !important;
  }
  .pane-tab.active {
    background: #EFF4FF !important;
    color: #2563EB !important;
  }
  .pane-header {
    padding: 12px 14px;
  }
  .pane-title {
    font-size: 14px;
  }
  .active-patient-card {
    padding: 12px 14px;
  }
  .patient-main-info {
    gap: 10px !important;
    margin-bottom: 12px !important;
  }
  .patient-main-actions {
    width: 100%;
    display: grid !important;
    grid-template-columns: repeat(auto-fit, minmax(88px, 1fr));
    gap: 8px !important;
  }
  .patient-main-actions :deep(.t-button) {
    width: 100%;
    height: 32px;
    border-radius: 6px;
    font-size: 13px;
  }
  .patient-main-info :deep(.t-avatar) {
    width: 40px !important;
    height: 40px !important;
    font-size: 16px !important;
  }
  .active-pat-name {
    font-size: 16px;
  }
  .vitals-section {
    padding: 12px;
    margin-bottom: 12px;
  }
  .section-sub-title {
    margin-bottom: 8px;
  }
  .active-patient-empty {
    padding: 12px 14px !important;
    min-height: auto !important;
    flex: none !important;
  }
  .active-patient-empty .empty-icon,
  .active-patient-empty .empty-desc {
    display: none !important;
  }
  .active-patient-empty .empty-title {
    margin: 0 !important;
    font-size: 13px !important;
    color: #64748B !important;
    font-weight: 500 !important;
  }
  .vitals-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 8px;
  }
  .diagnostics-section {
    margin-top: 12px !important;
    padding-top: 12px !important;
  }
  .workbench-history-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 8px !important;
    margin-bottom: 10px !important;
  }
  .workbench-diag-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 10px !important;
  }
  .workbench-diag-grid > div {
    border-right: none !important;
    padding-left: 0 !important;
    padding-right: 0 !important;
    border-bottom: none;
    padding-bottom: 0;
  }
  .workbench-diag-grid > div:first-child {
    border-right: 1px solid #E5E7EB !important;
    padding-right: 8px !important;
  }
  .workbench-diag-grid > div:last-child {
    grid-column: 1 / -1;
    border-top: 1px solid #E5E7EB;
    padding-top: 8px;
  }
  .queue-tab-content {
    padding: 0 !important;
    overflow: visible;
  }
  .time-filter-wrapper {
    margin-bottom: 8px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .workbench-right .mobile-card-list {
    gap: 10px;
  }
  .workbench-right .mobile-card {
    padding: 12px 14px;
    gap: 10px;
  }
  .workbench-right .mobile-card-head {
    padding-bottom: 0;
    border-bottom: none;
    align-items: center;
  }
  .workbench-wait-idx {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #E5E7EB;
    color: #9CA3AF;
    font-size: 12px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .workbench-right .mobile-card-actions {
    margin-top: 0;
    padding-top: 10px;
    gap: 8px;
  }
  .workbench-right .mobile-card-actions .btn {
    height: 30px !important;
    min-height: 30px !important;
    padding: 0 12px !important;
    font-size: 12px !important;
    border-radius: 6px !important;
  }
  .workbench-right .mobile-card-empty {
    padding: 24px 14px;
    font-size: 13px;
    color: #94A3B8;
    text-align: center;
    background: #FFFFFF;
    border-radius: 12px;
    border: 1px dashed #E2E8F0;
  }
  .time-filter-wrapper::-webkit-scrollbar {
    display: none;
  }
  .appt-search-btn {
    height: 40px !important;
    border-radius: 10px !important;
  }
}
</style>
