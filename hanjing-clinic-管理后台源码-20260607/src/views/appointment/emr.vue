<script setup lang="ts">
import { genderLabel } from '@/utils/gender'
import { hasPermission } from '@/utils/permission'
import { ref, onMounted, computed, watch } from 'vue'
import { useRouter, useRoute, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { MessagePlugin, QRCode } from 'tdesign-vue-next'
import request from '@/utils/request'
import { navigateToParent } from '@/utils/routeNavigation'
import AppointmentChargeDialog from '@/components/AppointmentChargeDialog.vue'
import TechnicianSelect from '@/components/TechnicianSelect.vue'
import { createCheckoutLifecycle, type CheckoutAttempt } from '@/utils/checkoutLifecycle'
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
import { createNativePay, getAdminPayStatus, isPaidStatus } from '@/utils/wechatCashier'

const router = useRouter()
const route = useRoute()
const apptId = route.params.id as string

const loading = ref(true)
const submitting = ref(false)
const savingOnly = ref(false)

const getShanghaiDateString = (date = new Date()) => {
  const shanghaiDate = new Date(date.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }))
  const year = shanghaiDate.getFullYear()
  const month = String(shanghaiDate.getMonth() + 1).padStart(2, '0')
  const day = String(shanghaiDate.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const addDaysInShanghai = (days: number) => {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return getShanghaiDateString(date)
}

const formatDate = (val: any) => {
  if (!val) return '—'
  return String(val).substring(0, 10)
}

// Data states
const appt = ref<any>({})
const essReport = ref<any>(null)
const snoreReport = ref<any>(null)

// EMR Form States
const diagnosis = ref('')
const prescription = ref('')
const doctorAdvice = ref('')
const note = ref('')
const medicalHistory = ref('')
const allergyHistory = ref('')

const nextAdjustDate = ref(addDaysInShanghai(14))

// Device Adjustments States (for existing active treatment adjustment)
const activeTreatment = ref<any>(null)
const syncAdjust = ref(true)
const adjustedAdvancement = ref(4.0)
const patientFeedback = ref('舒适度良好，无明显下颌酸痛或流涎')
const adjustInstructions = ref('')

// Historical EMRs States
const historyRecords = ref<any[]>([])
const historyDialogVisible = ref(false)
const selectedHistoryRecord = ref<any>(null)

const showHistoryDetail = (record: any) => {
  selectedHistoryRecord.value = record
  historyDialogVisible.value = true
}

const computedAvgWear = computed(() => {
  if (!activeTreatment.value || !activeTreatment.value.logs || activeTreatment.value.logs.length === 0) return '0'
  const total = activeTreatment.value.logs.reduce((sum: number, log: any) => sum + (log.wear_duration || 0), 0)
  return (total / activeTreatment.value.logs.length).toFixed(1)
})

const computedAvgComfort = computed(() => {
  if (!activeTreatment.value || !activeTreatment.value.logs || activeTreatment.value.logs.length === 0) return '0'
  const total = activeTreatment.value.logs.reduce((sum: number, log: any) => sum + (log.comfort || 0), 0)
  return (total / activeTreatment.value.logs.length).toFixed(1)
})

// Templates
const diagnosisTemplates = [
  '轻度阻塞性睡眠呼吸暂停低通气综合征 (OSAHS)，伴单纯性鼾症。',
  '中度阻塞性睡眠呼吸暂停低通气综合征 (OSAHS)，AHI 18次/小时，伴中度日间嗜睡。',
  '重度阻塞性睡眠呼吸暂停低通气综合征 (OSAHS)，AHI 32次/小时，伴夜间低氧血症。',
  '习惯性单纯打鼾（鼾症），无明显呼吸暂停与缺氧。'
]

const prescriptionTemplates = [
  '定制式下颌前移阻鼾器 HJ-MAD-03',
  '定制式下颌前移阻鼾器 HJ-MAD-02 (轻量版)',
  '家庭睡眠监测 (HSAT) 复查',
  '阻鼾器专用清洁泡腾片 + 阻鼾舒眠记忆枕'
]

const adviceTemplates = [
  '建议每晚配戴阻鼾器不低于 6 小时。初戴 1-2 周内可能有关节微酸或流涎反应，属正常现象。',
  '配戴治疗期间注意保持口腔卫生，每日晨起后使用清水及泡腾片清洁设备。',
  '避开侧卧或俯卧，尽量保持平卧，有助于减轻气道阻塞。两周后门诊复查微调下颌前伸度。',
  '建议控制体重，戒烟限酒，避免在睡前服用镇静催眠类药物。'
]

// Fetch Appointment and Assessment data
const fetchData = async () => {
  if (!apptId || apptId === 'undefined' || apptId === 'null') {
    MessagePlugin.error('缺少就诊预约编号')
    loading.value = false
    return
  }
  loading.value = true
  try {
    const res: any = await request.get(`/api/admin/appointments/${apptId}`)
    if (res.code === 200 && res.data) {
      appt.value = res.data
      
      // Load patient's medical history and allergy history from appointment data
      medicalHistory.value = appt.value.patient_medical_history || ''
      allergyHistory.value = appt.value.patient_allergy_history || ''
      
      // Pre-fill prescription if symptoms suggest it
      prescription.value = '定制式下颌前移阻鼾器 HJ-MAD-03'
      diagnosis.value = appt.value.symptom_desc ? `初步诊断：${appt.value.symptom_desc}。建议配戴阻鼾器治疗。` : ''
      doctorAdvice.value = '建议每晚配戴阻鼾器不低于 6 小时。两周后门诊复查微调下颌前伸度。'

      // Fetch ESS report if linked
      if (appt.value.ess_assessment_id) {
        try {
          const essRes: any = await request.get(`/api/admin/assessments/ess/${appt.value.ess_assessment_id}`)
          if (essRes.code === 200) {
            essReport.value = essRes.data
          }
        } catch (e) {
          console.error('获取ESS报告失败', e)
        }
      }

      // Fetch Snore report if linked
      if (appt.value.snore_assessment_id) {
        try {
          const snoreRes: any = await request.get(`/api/admin/assessments/snore/${appt.value.snore_assessment_id}`)
          if (snoreRes.code === 200) {
            snoreReport.value = snoreRes.data
          }
        } catch (e) {
          console.error('获取鼾声报告失败', e)
        }
      }

      // Fetch historical EMRs
      if (appt.value.patient_id) {
        try {
          const historyRes: any = await request.get(`/api/admin/patients/${appt.value.patient_id}/medical-records`)
          if (historyRes.code === 200) {
            historyRecords.value = Array.isArray(historyRes.data) ? historyRes.data : []
          }
        } catch (e) {
          console.error('获取历史病历失败', e)
        }
      }

      // Fetch active treatment profile
      if (appt.value.patient_id) {
        try {
          const treatmentRes: any = await request.get(`/api/admin/patients/${appt.value.patient_id}/treatment`)
          if (treatmentRes.code === 200 && treatmentRes.data) {
            activeTreatment.value = treatmentRes.data
            // Set default value for adjustments based on the active treatment
            adjustedAdvancement.value = Number(activeTreatment.value.current_advancement) || 4.0
          }
        } catch (e) {
          console.error('获取治疗建档信息失败', e)
        }
      }


    } else {
      MessagePlugin.error('预约记录加载失败')
    }
  } catch (error) {
    console.error(error)
    MessagePlugin.error('获取门诊接诊数据失败')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  fetchData()
})

const applyTemplate = (type: 'diagnosis' | 'prescription' | 'advice', text: string) => {
  if (type === 'diagnosis') diagnosis.value = text
  else if (type === 'prescription') {
    prescription.value = text

  }
  else if (type === 'advice') doctorAdvice.value = text
}

const formatDuration = (seconds: number) => {
  if (!seconds) return '0分钟'
  const mins = Math.floor(seconds / 60)
  return `${mins}分钟`
}

const buildConsultationPayload = (includeTreatment = true) => {
  const payload: any = {
    medical_record: {
      doctor_id: appt.value.doctor_id,
      store_id: appt.value.store_id,
      visit_date: getShanghaiDateString(),
      diagnosis: diagnosis.value,
      prescription: prescription.value,
      doctor_advice: doctorAdvice.value,
      note: note.value,
      medical_history: medicalHistory.value,
      allergy_history: allergyHistory.value
    }
  }

  if (!includeTreatment) return payload

  if (activeTreatment.value && syncAdjust.value) {
    payload.treatment = { treatment_id: activeTreatment.value.id }
    payload.adjustment = {
      create: true,
      adjust_date: getShanghaiDateString(),
      operator_id: appt.value.doctor_id,
      adjusted_advancement: adjustedAdvancement.value,
      patient_feedback: patientFeedback.value,
      instructions: adjustInstructions.value,
      next_adjust_date: nextAdjustDate.value
    }
    if (nextAdjustDate.value) {
      payload.follow_up = {
        create: true,
        doctor_id: appt.value.doctor_id,
        title: `阻鼾器参数微调 - 复查`,
        description: `已调至 ${adjustedAdvancement.value}mm (反馈: ${patientFeedback.value})，安排门诊复诊。`,
        due_date: nextAdjustDate.value
      }
    }
  }

  return payload
}

const validateConsultationForm = () => {
  if (!diagnosis.value.trim()) {
    MessagePlugin.warning('请输入临床诊断结果')
    return false
  }
  return true
}

const handleSaveOnly = async () => {
  if (!validateConsultationForm()) return

  savingOnly.value = true
  try {
    const payload = buildConsultationPayload(false)
    const saveRes: any = await request.post(`/api/admin/appointments/${appt.value.id}/save-consultation`, {
      medical_record: payload.medical_record
    })

    if (saveRes.code === 200) {
      MessagePlugin.success('诊疗信息已保存，预约未结束')
    } else {
      MessagePlugin.error(saveRes.message || '保存诊疗信息失败')
    }
  } catch (error) {
    console.error(error)
    MessagePlugin.error(error instanceof Error ? error.message : '保存诊疗信息失败')
  } finally {
    savingOnly.value = false
  }
}

const completeSuccessVisible = ref(false)

const closeCompleteSuccessDialog = () => {
  completeSuccessVisible.value = false
  navigateToParent(router, route, '/appointment')
}

const handleSubmit = async () => {
  if (!validateConsultationForm()) return

  submitting.value = true
  try {
    const payload = buildConsultationPayload()
    const emrRes: any = await request.post(`/api/admin/appointments/${appt.value.id}/complete-consultation`, payload)

    if (emrRes.code === 200) {
      MessagePlugin.success('诊疗录入成功，患者已就诊完毕并完成建档！')
      completeSuccessVisible.value = true
    } else {
      MessagePlugin.error(emrRes.message || '诊疗录入失败')
    }
  } catch (error) {
    console.error(error)
    MessagePlugin.error(error instanceof Error ? error.message : '提交诊疗数据失败')
  } finally {
    submitting.value = false
  }
}

/* ---- Extra Charge & Complete Consultation ---- */
const appointmentCharge = ref<InstanceType<typeof AppointmentChargeDialog>>()
const pendingCompleteAfterCharge = ref(false)
const checkoutVisible = ref(false)
const checkoutLoading = ref(false)
const checkoutSuccess = ref(false)
const consultationCompletedAfterPay = ref(false)
const orderResult = ref<any>(null)
const nativePayInfo = ref<any>(null)
const miniPayOrderNo = ref('')
const payWaiting = ref(false)
const cashierSession = createCashierSession(request)
const checkoutFlow = createCheckoutLifecycle(() => `${router.currentRoute.value.fullPath}:${appt.value?.id || ''}`)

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

const totalChargeAmount = computed(() =>
  billingItems.value.reduce((sum, item) => sum + (item.price * item.quantity), 0)
)
const payableChargeAmount = computed(() => {
  const diff = totalChargeAmount.value - discountAmount.value
  return diff > 0 ? diff : 0
})

async function fetchCheckoutProductOptions() {
  try {
    productOptions.value = await fetchCheckoutProducts(request)
  } catch (error) {
    console.error('获取商品列表失败:', error)
    MessagePlugin.error('获取商品列表失败')
  }
}

async function completeConsultationAfterPayment() {
  if (!appt.value?.id || consultationCompletedAfterPay.value) return
  const payload = buildConsultationPayload()
  const emrRes: any = await request.post(`/api/admin/appointments/${appt.value.id}/complete-consultation`, payload)
  if (emrRes.code === 200) {
    consultationCompletedAfterPay.value = true
  } else {
    throw new Error(emrRes.message || '保存病历并结束就诊失败')
  }
}

async function openCheckoutAndComplete() {
  if (!appt.value?.id) return
  if (!(['order:add', 'order:view', 'medical_record:complete'].every(hasPermission))) return
  if (!validateConsultationForm()) return

  if (appt.value.status === 'pending_payment') {
    pendingCompleteAfterCharge.value = true
    await appointmentCharge.value?.open(appt.value.id)
    return
  }

  const attempt = checkoutFlow.begin()
  cashierSession.reset()
  checkoutSuccess.value = false
  consultationCompletedAfterPay.value = false
  checkoutLoading.value = true
  if (productOptions.value.length === 0) await fetchCheckoutProductOptions()
  try {
    if (!checkoutFlow.isCurrent(attempt)) return
    billingItems.value = await appointmentBillingItems(request, productOptions.value, appt.value.id)
    if (!checkoutFlow.isCurrent(attempt)) return
  } catch (error: any) {
    if (checkoutFlow.isCurrent(attempt)) MessagePlugin.error(error?.message || '获取预约收费信息失败')
    return
  } finally {
    if (checkoutFlow.isCurrent(attempt)) checkoutLoading.value = false
  }

  discountAmount.value = 0
  payMethod.value = 'wechat_native'
  fulfillmentTechnicianId.value = ''
  nativePayInfo.value = null
  miniPayOrderNo.value = ''
  payWaiting.value = false
  orderResult.value = null
  deliveryType.value = 'offline_direct'
  shippingReceiver.value = appt.value.patient_name || ''
  shippingPhone.value = appt.value.patient_phone || ''
  shippingAddressStr.value = ''
  checkoutVisible.value = true
}

async function handleChargeDialogChanged() {
  if (!apptId) return
  try {
    const res: any = await request.get(`/api/admin/appointments/${apptId}`)
    if (res.code === 200 && res.data) {
      appt.value = res.data
      if (pendingCompleteAfterCharge.value && res.data.status !== 'pending_payment') {
        pendingCompleteAfterCharge.value = false
        await completeConsultationAfterPayment()
        MessagePlugin.success('预约收费成功，已保存诊疗记录并结束就诊！')
        navigateToParent(router, route, '/appointment')
      }
    }
  } catch (error: any) {
    MessagePlugin.error(error?.message || '自动结束就诊失败，请手动点击“保存并结束就诊”')
  }
}

function closeCheckoutDialog() {
  if (checkoutSuccess.value) {
    closePaidCheckout()
    return
  }
  checkoutVisible.value = false
  checkoutFlow.invalidate()
}

function leaveCheckout() {
  checkoutFlow.invalidate()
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

  try {
    await completeConsultationAfterPayment()
    MessagePlugin.success('收款成功，已自动保存诊疗记录并结束就诊！')
  } catch (error: any) {
    MessagePlugin.error(error?.message || '收款已成功，但自动结束就诊失败，请关闭弹窗后手动保存')
  }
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
  const shouldNavigate = consultationCompletedAfterPay.value || checkoutSuccess.value
  checkoutFlow.invalidate()
  checkoutLoading.value = false
  checkoutVisible.value = false
  checkoutSuccess.value = false
  orderResult.value = null
  if (shouldNavigate) {
    navigateToParent(router, route, '/appointment')
  }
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

async function submitCheckout() {
  if (checkoutLoading.value) return
  const attempt = checkoutFlow.capture()
  if (!checkoutFlow.isCurrent(attempt) || !appt.value) return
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
    let shipAddr: any = {
      receiver: shippingReceiver.value,
      phone: shippingPhone.value,
      detail: '到店自提',
      deliveryMethod: 'pickup'
    }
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
    }

    const payload = {
      patient_id: Number(appt.value.patient_id),
      items: serializeBillingItems(billingItems.value),
      pay_amount: payableChargeAmount.value,
      discount_amount: discountAmount.value,
      pay_method: payMethod.value,
      payment_confirmed: ['cash', 'bank'].includes(payMethod.value),
      technician_id: hasDeviceBillingItem.value && fulfillmentTechnicianId.value ? Number(fulfillmentTechnicianId.value) : undefined,
      appointment_id: Number(appt.value.id),
      type: orderType,
      status: orderStatus,
      shipping_address: shipAddr
    }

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
  if (!orderResult.value) {
    MessagePlugin.warning('暂无可打印的收费小票')
    return
  }
  const printWin = window.open('', '_blank', 'width=420,height=680')
  if (!printWin) {
    MessagePlugin.warning('打印窗口被拦截，请允许浏览器弹出窗口后重试')
    return
  }
  const doc = printWin.document
  doc.open()
  doc.write('<!doctype html><html><head><meta charset="utf-8"><title>兴康明诊所 · 收费凭证</title></head><body></body></html>')
  doc.close()

  const style = doc.createElement('style')
  style.textContent = `
    * { box-sizing: border-box; }
    body { font-family: "PingFang SC", "Microsoft YaHei", sans-serif; color: #111827; width: 320px; margin: 18px auto; font-size: 12px; line-height: 1.6; }
    .title { text-align: center; font-size: 16px; font-weight: 700; margin-bottom: 4px; }
    .sub { text-align: center; font-size: 11px; color: #4B5563; padding-bottom: 10px; border-bottom: 1px dashed #9CA3AF; margin-bottom: 10px; }
    .row { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
    .row span:first-child { color: #4B5563; flex-shrink: 0; }
    .row span:last-child { text-align: right; word-break: break-all; }
    .divider { border-top: 1px dashed #9CA3AF; margin: 10px 0; }
    .item-row { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
    .total-row { display: flex; justify-content: space-between; font-size: 14px; font-weight: 700; margin-top: 6px; }
    .footer { text-align: center; font-size: 11px; color: #6B7280; margin-top: 16px; padding-top: 10px; border-top: 1px dashed #9CA3AF; }
    @media print { body { margin: 4mm auto; } }
  `
  doc.head.appendChild(style)

  const title = doc.createElement('div')
  title.className = 'title'
  title.textContent = '兴康明诊所 · 收费凭证'
  const sub = doc.createElement('div')
  sub.className = 'sub'
  sub.textContent = appt.value?.store_name || '门诊收费小票'
  doc.body.append(title, sub)

  const metaRows: Array<[string, string]> = [
    ['订单编号', String(orderResult.value.orderNo || '—')],
    ['结账客户', String(orderResult.value.patientName || appt.value?.patient_name || '—')],
    ['支付方式', String(orderResult.value.payMethodText || '—')],
    ['交易时间', String(orderResult.value.time || '—')],
  ]
  for (const [k, v] of metaRows) {
    const r = doc.createElement('div')
    r.className = 'row'
    const l = doc.createElement('span')
    l.textContent = `${k}：`
    const val = doc.createElement('span')
    val.textContent = v
    r.append(l, val)
    doc.body.appendChild(r)
  }

  const d1 = doc.createElement('div')
  d1.className = 'divider'
  doc.body.appendChild(d1)

  for (const item of billingItems.value) {
    const prodName = item.product_name || productOptions.value.find(p => String(p.id) === String(item.product_id))?.name || '收费项目'
    const qty = Number(item.quantity || 1)
    const subTotal = ((Number(item.price || 0) * qty) / 100).toFixed(2)
    const r = doc.createElement('div')
    r.className = 'item-row'
    const left = doc.createElement('span')
    left.textContent = `${prodName} × ${qty}`
    const right = doc.createElement('span')
    right.textContent = `¥${subTotal}`
    r.append(left, right)
    doc.body.appendChild(r)
  }

  const d2 = doc.createElement('div')
  d2.className = 'divider'
  doc.body.appendChild(d2)

  const discRow = doc.createElement('div')
  discRow.className = 'row'
  const dl = doc.createElement('span')
  dl.textContent = '优惠减免：'
  const dv = doc.createElement('span')
  dv.textContent = `-¥${(discountAmount.value / 100).toFixed(2)}`
  discRow.append(dl, dv)
  doc.body.appendChild(discRow)

  const totalRow = doc.createElement('div')
  totalRow.className = 'total-row'
  const tl = doc.createElement('span')
  tl.textContent = '实付金额：'
  const tv = doc.createElement('span')
  tv.textContent = `¥${orderResult.value.payable || '0.00'}`
  totalRow.append(tl, tv)
  doc.body.appendChild(totalRow)

  const footer = doc.createElement('div')
  footer.className = 'footer'
  footer.textContent = '谢谢惠顾，请妥善保管收款凭证。'
  doc.body.appendChild(footer)

  printWin.focus()
  printWin.print()
}

function formatAppointmentSlot(dateVal: unknown, timeVal: unknown) {
  let dateStr = ''
  if (dateVal) {
    const raw = String(dateVal).trim()
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime()) && raw.includes('T')) {
      dateStr = getShanghaiDateString(parsed)
    } else if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
      dateStr = raw.slice(0, 10)
    } else {
      dateStr = raw
    }
  }
  const timeStr = String(timeVal || '').trim()
  return [dateStr, timeStr].filter(Boolean).join(' ') || '—'
}

function handlePrintMedicalRecord(receiptInfo?: any) {
  if (!appt.value) {
    MessagePlugin.warning('暂无可打印的就诊信息')
    return
  }
  const printWin = window.open('', '_blank', 'width=820,height=900')
  if (!printWin) {
    MessagePlugin.warning('打印窗口被拦截，请允许浏览器弹出窗口后重试')
    return
  }
  const doc = printWin.document
  doc.open()
  doc.write('<!doctype html><html><head><meta charset="utf-8"><title>门诊诊疗病历单</title></head><body></body></html>')
  doc.close()

  const style = doc.createElement('style')
  style.textContent = `
    * { box-sizing: border-box; }
    body { font-family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif; color: #111827; margin: 32px 36px; line-height: 1.65; font-size: 13px; }
    .doc-header { text-align: center; padding-bottom: 12px; border-bottom: 2px solid #111827; margin-bottom: 14px; }
    .clinic-name { font-size: 14px; font-weight: 600; color: #4B5563; letter-spacing: 2px; }
    .doc-title { font-size: 20px; font-weight: 700; letter-spacing: 3px; color: #111827; margin-top: 2px; }
    .doc-meta-top { display: flex; justify-content: space-between; font-size: 12px; color: #4B5563; margin-top: 10px; }
    .patient-strip { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px 18px; padding: 10px 0 12px; border-bottom: 1px solid #D1D5DB; margin-bottom: 16px; font-size: 13px; }
    .patient-field { display: flex; gap: 6px; align-items: baseline; }
    .patient-label { color: #6B7280; white-space: nowrap; }
    .patient-val { color: #111827; font-weight: 600; }
    .block-heading { font-size: 13px; font-weight: 700; color: #111827; letter-spacing: 1px; margin: 16px 0 8px; }
    .emr-list { display: flex; flex-direction: column; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid #D1D5DB; }
    .emr-row { display: flex; align-items: flex-start; gap: 10px; padding: 3px 0; }
    .emr-label { width: 108px; flex-shrink: 0; font-weight: 600; color: #374151; }
    .emr-val { flex: 1; color: #111827; white-space: pre-wrap; word-break: break-word; }
    table.three-line { width: 100%; border-collapse: collapse; margin-top: 4px; border-top: 1.5px solid #111827; border-bottom: 1.5px solid #111827; }
    table.three-line th { padding: 8px 6px; font-size: 12px; font-weight: 600; color: #374151; text-align: left; border-bottom: 1px solid #9CA3AF; }
    table.three-line td { padding: 8px 6px; font-size: 13px; color: #111827; border-bottom: 1px dashed #E5E7EB; }
    table.three-line tbody tr:last-child td { border-bottom: none; }
    table.three-line .num { text-align: right; white-space: nowrap; }
    .fee-footer { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding-top: 10px; font-size: 12px; color: #4B5563; flex-wrap: wrap; }
    .fee-totals { display: flex; align-items: baseline; gap: 16px; margin-left: auto; color: #111827; }
    .fee-paid { font-size: 15px; font-weight: 700; color: #111827; }
    .doc-footer { display: flex; justify-content: space-between; margin-top: 34px; padding-top: 12px; border-top: 1px solid #D1D5DB; font-size: 12px; color: #374151; }
    @media print { body { margin: 14mm; } }
  `
  doc.head.appendChild(style)

  const header = doc.createElement('div')
  header.className = 'doc-header'
  const clinicNameEl = doc.createElement('div')
  clinicNameEl.className = 'clinic-name'
  clinicNameEl.textContent = '兴康明诊所'
  const titleEl = doc.createElement('div')
  titleEl.className = 'doc-title'
  titleEl.textContent = receiptInfo ? '门诊病历及收费清单' : '门诊诊疗病历单'
  const sub = doc.createElement('div')
  sub.className = 'doc-meta-top'
  const s1 = doc.createElement('span')
  s1.textContent = `预约单号：${appt.value.appointment_no || appt.value.id}`
  const s2 = doc.createElement('span')
  s2.textContent = `门店：${appt.value.store_name || '—'}`
  const s3 = doc.createElement('span')
  s3.textContent = `就诊日期：${getShanghaiDateString()}`
  sub.append(s1, s2, s3)
  header.append(clinicNameEl, titleEl, sub)
  doc.body.appendChild(header)

  // Clean borderless patient info strip
  const patientStrip = doc.createElement('div')
  patientStrip.className = 'patient-strip'
  const infoFields: Array<[string, string]> = [
    ['患者姓名', appt.value.patient_name || '—'],
    ['性别/年龄', `${genderLabel(appt.value.patient_gender)} · ${appt.value.patient_age ?? '—'}岁`],
    ['联系电话', appt.value.patient_phone || '—'],
    ['接诊医生', appt.value.doctor_name || '—'],
    ['预约时段', formatAppointmentSlot(appt.value.appointment_date, appt.value.appointment_time)],
    ['病历编号', appt.value.patient_no || '—']
  ]
  for (const [k, v] of infoFields) {
    const field = doc.createElement('div')
    field.className = 'patient-field'
    const lbl = doc.createElement('span')
    lbl.className = 'patient-label'
    lbl.textContent = `${k}：`
    const val = doc.createElement('span')
    val.className = 'patient-val'
    val.textContent = v
    field.append(lbl, val)
    patientStrip.appendChild(field)
  }
  doc.body.appendChild(patientStrip)

  // Clean medical record paragraphs (no heavy grid boxes)
  const emrTitle = doc.createElement('div')
  emrTitle.className = 'block-heading'
  emrTitle.textContent = '诊疗记录'
  doc.body.appendChild(emrTitle)

  const emrList = doc.createElement('div')
  emrList.className = 'emr-list'
  const emrRows: Array<[string, string]> = [
    ['既往病史', medicalHistory.value.trim() || '无特殊既往史'],
    ['过敏史', allergyHistory.value.trim() || '否认药物/食物过敏史'],
    ['临床诊断', diagnosis.value.trim() || '未填写'],
    ['治疗方案/处方', prescription.value.trim() || '未开具处方'],
    ['医嘱建议', doctorAdvice.value.trim() || '无'],
  ]
  if (note.value.trim()) {
    emrRows.push(['补充备注', note.value.trim()])
  }
  for (const [label, val] of emrRows) {
    const row = doc.createElement('div')
    row.className = 'emr-row'
    const lbl = doc.createElement('div')
    lbl.className = 'emr-label'
    lbl.textContent = `${label}：`
    const content = doc.createElement('div')
    content.className = 'emr-val'
    content.textContent = val
    row.append(lbl, content)
    emrList.appendChild(row)
  }
  doc.body.appendChild(emrList)

  // Classic three-line billing table when printing combined receipt
  if (receiptInfo) {
    const feeTitle = doc.createElement('div')
    feeTitle.className = 'block-heading'
    feeTitle.textContent = '收费明细'
    doc.body.appendChild(feeTitle)

    const itemsTable = doc.createElement('table')
    itemsTable.className = 'three-line'
    const thead = doc.createElement('thead')
    const headTr = doc.createElement('tr')
    for (const [text, isNum] of [['项目 / 商品名称', false], ['单价', true], ['数量', true], ['小计', true]] as Array<[string, boolean]>) {
      const th = doc.createElement('th')
      if (isNum) th.className = 'num'
      th.textContent = text
      headTr.appendChild(th)
    }
    thead.appendChild(headTr)
    itemsTable.appendChild(thead)

    const tbody = doc.createElement('tbody')
    for (const item of billingItems.value) {
      const prodName = item.product_name || productOptions.value.find(p => String(p.id) === String(item.product_id))?.name || '收费项目'
      const unitPrice = (Number(item.price || 0) / 100).toFixed(2)
      const qty = Number(item.quantity || 1)
      const subTotal = ((Number(item.price || 0) * qty) / 100).toFixed(2)
      const tr = doc.createElement('tr')
      const tdName = doc.createElement('td')
      tdName.textContent = prodName
      const tdPrice = doc.createElement('td')
      tdPrice.className = 'num'
      tdPrice.textContent = `¥${unitPrice}`
      const tdQty = doc.createElement('td')
      tdQty.className = 'num'
      tdQty.textContent = String(qty)
      const tdSub = doc.createElement('td')
      tdSub.className = 'num'
      tdSub.textContent = `¥${subTotal}`
      tr.append(tdName, tdPrice, tdQty, tdSub)
      tbody.appendChild(tr)
    }
    itemsTable.appendChild(tbody)
    doc.body.appendChild(itemsTable)

    const feeFooter = doc.createElement('div')
    feeFooter.className = 'fee-footer'
    const leftSum = doc.createElement('span')
    leftSum.textContent = `订单号：${receiptInfo.orderNo || '—'} · ${receiptInfo.payMethodText || '—'} · ${receiptInfo.time || '—'}`
    const totals = doc.createElement('div')
    totals.className = 'fee-totals'
    const totalSpan = doc.createElement('span')
    totalSpan.textContent = `合计 ¥${(totalChargeAmount.value / 100).toFixed(2)}`
    const discSpan = doc.createElement('span')
    discSpan.textContent = `优惠 -¥${(discountAmount.value / 100).toFixed(2)}`
    const paidSpan = doc.createElement('span')
    paidSpan.className = 'fee-paid'
    paidSpan.textContent = `实付：¥${receiptInfo.payable || '0.00'}`
    totals.append(totalSpan, discSpan, paidSpan)
    feeFooter.append(leftSum, totals)
    doc.body.appendChild(feeFooter)
  }

  const footer = doc.createElement('div')
  footer.className = 'doc-footer'
  const docSign = doc.createElement('span')
  docSign.textContent = `接诊医生签名：${appt.value.doctor_name || '__________'}`
  const patientSign = doc.createElement('span')
  patientSign.textContent = '患者/家属确认：__________'
  const printTime = doc.createElement('span')
  printTime.textContent = `打印日期：${getShanghaiDateString()}`
  footer.append(docSign, patientSign, printTime)
  doc.body.appendChild(footer)

  printWin.focus()
  printWin.print()
}
</script>

<template>
  <div class="page-container">
    <AppointmentChargeDialog ref="appointmentCharge" @changed="handleChargeDialogChanged" />
    <div class="page-title-row">
      <div>
        <div class="page-title">门诊诊疗与病历建档</div>
        <div class="page-title-sub">录入患者电子病历、处方方案与医嘱</div>
      </div>
      <div class="mobile-detail-actions" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
        <button class="btn btn-outline" @click="navigateToParent(router, route, '/appointment')">取消</button>
        <button
          v-if="hasPermission('order:add') && hasPermission('order:view') && hasPermission('medical_record:complete')"
          class="btn btn-warning"
          :disabled="loading || submitting || savingOnly || Boolean(appt?.cashier_order_id)"
          @click="openCheckoutAndComplete"
        >
          {{ appt?.cashier_order_id ? (appt.cashier_order_status === 'pending' ? '已有待支付订单' : '已开单收银') : '收费并结束就诊' }}
        </button>
        <button v-permission="'medical_record:complete'" class="btn btn-primary" :disabled="submitting || savingOnly" @click="handleSubmit">
          {{ submitting ? '提交中...' : '保存并结束就诊' }}
        </button>
      </div>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在加载就诊患者信息及睡眠分析报告...</p>
    </div>

    <div v-else class="workspace-body card-grid-2">
      <!-- Left Column: Patient Info & Diagnostic Reports -->
      <div class="column-left">
        <!-- Patient Info Card -->
        <div class="panel patient-card">
          <div class="panel-header">
            <div class="panel-title"><AppIcon name="user" />  就诊患者信息</div>
            <span class="tag tag-blue">接诊中</span>
          </div>
          <div class="info-grid">
            <div class="info-item">
              <div class="info-label">姓名</div>
              <div class="info-value font-bold">{{ appt.patient_name }}</div>
            </div>
            <div class="info-item">
              <div class="info-label">性别/年龄</div>
              <div class="info-value">{{ genderLabel(appt.patient_gender) }} / {{ appt.patient_age }}岁</div>
            </div>
            <div class="info-item">
              <div class="info-label">联系电话</div>
              <div class="info-value">{{ appt.patient_phone }}</div>
            </div>
            <div class="info-item">
              <div class="info-label">接诊医生</div>
              <div class="info-value">{{ appt.doctor_name }}</div>
            </div>
            <div class="info-item">
              <div class="info-label">就诊科室</div>
              <div class="info-value">睡眠呼吸科</div>
            </div>
            <div class="info-item">
              <div class="info-label">挂号时间</div>
              <div class="info-value">{{ appt.appointment_date }} · {{ appt.appointment_time }}</div>
            </div>
          </div>
          <div class="symptom-section" style="margin-top: 12px;">
            <div class="symptom-title"><AppIcon name="message" />  患者主诉：</div>
            <div class="symptom-desc" style="margin-bottom: 12px;">{{ appt.symptom_desc || '无主诉描述' }}</div>
            
            <!-- Vitals Grid inside info card -->
            <div v-if="appt.pre_exam" style="border-top: 1px solid #E5E7EB; padding-top: 12px; margin-top: 12px;">
              <div class="symptom-title" style="margin-bottom: 8px;"><AppIcon name="stethoscope" />  预检体征数据：</div>
              <div class="emr-vitals-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px;">
                <div style="background: #FFF; padding: 6px 10px; border-radius: 6px; border: 1px solid #E5E7EB; text-align: center;">
                  <div style="font-size: 11px; color: #9CA3AF;">身高/体重</div>
                  <div style="font-size: 13px; font-weight: 700; color: #374151;">{{ appt.pre_exam.height }}cm / {{ appt.pre_exam.weight }}kg</div>
                </div>
                <div style="background: #FFF; padding: 6px 10px; border-radius: 6px; border: 1px solid #E5E7EB; text-align: center;">
                  <div style="font-size: 11px; color: #9CA3AF;">血压 (高/低)</div>
                  <div style="font-size: 13px; font-weight: 700; color: #374151;">{{ appt.pre_exam.systolic_bp || '--' }}/{{ appt.pre_exam.diastolic_bp || '--' }}</div>
                </div>
                <div style="background: #FFF; padding: 6px 10px; border-radius: 6px; border: 1px solid #E5E7EB; text-align: center;">
                  <div style="font-size: 11px; color: #9CA3AF;">颈围 / BMI</div>
                  <div style="font-size: 13px; font-weight: 700; color: #374151;">{{ appt.pre_exam.neck_circumference || '--' }}cm / <span style="color: var(--primary-600);">{{ appt.pre_exam.bmi || '--' }}</span></div>
                </div>
              </div>
            </div>
            <div v-else style="border-top: 1px dashed #D1D5DB; padding-top: 10px; font-size: 12px; color: #F59E0B;">
              <AppIcon name="alert" />  本次就诊暂无录入的身高、体重等预检体征数据。
            </div>
          </div>
        </div>

        <!-- Diagnostic Reports Card (ESS & Snore) -->
        <div class="panel report-card">
          <div class="panel-header">
            <div class="panel-title"><AppIcon name="chart" />  睡眠筛查与 AI 鼾声监测报告</div>
          </div>
          
          <div class="reports-container">
            <!-- Sleep ESS Score -->
            <div v-if="essReport" class="report-box ess-box">
              <div class="report-box-title">
                <span><AppIcon name="file-text" />  ESS 嗜睡量表结果</span>
                <span class="score-badge" :class="essReport.total_score >= 10 ? 'red' : 'green'">
                  {{ essReport.total_score }}分 ({{ essReport.risk_level }})
                </span>
              </div>
              <div class="report-box-content">
                <p>患者自我评估日间嗜睡度较正常偏高，需重点关注夜间睡眠低氧与憋气情况。</p>
              </div>
            </div>
            <div v-else class="report-empty">
              <span><AppIcon name="file-text" />  暂无本次就诊关联的在线 ESS 嗜睡量表评估结果</span>
            </div>

            <!-- Snore AI Analysis -->
            <div v-if="snoreReport" class="report-box snore-box">
              <div class="report-box-title">
                <span><AppIcon name="volume" />  AI 鼾声录音分析报告</span>
                <span class="risk-badge" :class="snoreReport.risk_level">
                  {{ snoreReport.analysis_version === 2 ? '声音特征分析' : (snoreReport.risk_level === 'high' ? '高风险' : (snoreReport.risk_level === 'medium' ? '中风险' : '低风险')) }}
                </span>
              </div>
              <div class="report-box-content">
                <div class="metric-grid">
                  <div class="metric-item">
                    <span class="metric-lbl">录音时长</span>
                    <span class="metric-val">{{ formatDuration(snoreReport.duration) }}</span>
                  </div>
                  <div class="metric-item">
                    <span class="metric-lbl">{{ snoreReport.analysis_version === 2 ? '平均录音电平' : '平均分贝' }}</span>
                    <span class="metric-val">{{ snoreReport.avg_decibel }} {{ snoreReport.analysis_version === 2 ? 'dBFS' : 'dB' }}</span>
                  </div>
                  <div class="metric-item">
                    <span class="metric-lbl">{{ snoreReport.analysis_version === 2 ? '采样峰值电平' : '峰值分贝' }}</span>
                    <span class="metric-val">{{ snoreReport.peak_decibel }} {{ snoreReport.analysis_version === 2 ? 'dBFS' : 'dB' }}</span>
                  </div>
                  <div class="metric-item">
                    <span class="metric-lbl">{{ snoreReport.analysis_version === 2 ? '长静音间隔（非呼吸暂停）' : '呼吸暂停 (次数)' }}</span>
                    <span class="metric-val font-error">{{ snoreReport.apnea_events }} 次</span>
                  </div>
                </div>
                <div class="metric-desc">
                  <template v-if="snoreReport.analysis_version === 2">疑似鼾声占比 {{ snoreReport.snore_rate }}%。录音电平未经环境声压校准，声音分析不能判断是否存在呼吸暂停。</template>
                  <template v-else>鼾声占比 {{ snoreReport.snore_rate }}%，夜间监测过程中记录到 {{ snoreReport.apnea_events }} 次疑似呼吸暂停事件，提示气道塌陷风险。</template>
                </div>
              </div>
            </div>
            <div v-else class="report-empty">
              <span><AppIcon name="volume" />  暂无本次就诊关联的 AI 鼾声监测音频分析数据</span>
            </div>
          </div>
        </div>

        <!-- 阻鼾器治疗监测 (已建档患者可见) -->
        <div v-if="activeTreatment" class="panel treatment-monitor-card" style="margin-top: 16px;">
          <div class="panel-header">
            <div class="panel-title"><AppIcon name="settings" />  物理阻鼾治疗监测 (进行中)</div>
          </div>
          <div class="panel-body" style="padding: 14px; font-size: 13px; color: #4B5563;">
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; background: #EFF6FF; padding: 10px; border-radius: 6px; border: 1px solid #BFDBFE;">
              <div>设备型号: <strong>{{ activeTreatment.device_model || '—' }}</strong></div>
              <div>当前前伸量: <strong style="color: var(--primary-600);">{{ activeTreatment.current_advancement ?? '—' }} mm</strong></div>
              <div style="grid-column: span 2;">治疗启动: {{ formatDate(activeTreatment.start_date || activeTreatment.bound_at || activeTreatment.created_at) }}</div>
            </div>
            
            <!-- Average Wear Compliance -->
            <div v-if="activeTreatment.logs && activeTreatment.logs.length > 0" style="margin-bottom: 12px;">
              <div style="display: flex; justify-content: space-between; font-size: 12px; color: #6B7280; margin-bottom: 4px;">
                <span><AppIcon name="chart" />  近30日平均佩戴时长</span>
                <span style="font-weight: 700; color: #16A34A;">{{ computedAvgWear }} 小时</span>
              </div>
              <div style="display: flex; justify-content: space-between; font-size: 12px; color: #6B7280; margin-bottom: 4px;">
                <span><AppIcon name="smile" />  近30日均值舒适评分</span>
                <span style="font-weight: 700; color: #F59E0B;">{{ computedAvgComfort }} / 5 分</span>
              </div>
            </div>
            
            <!-- Previous Adjustments Timeline -->
            <div v-if="activeTreatment.adjustments && activeTreatment.adjustments.length > 0">
              <div style="font-weight: 600; font-size: 12px; color: #374151; margin-bottom: 6px;"><AppIcon name="clipboard" />  历史微调记录 (近3次)：</div>
              <div style="display: flex; flex-direction: column; gap: 6px; max-height: 120px; overflow-y: auto;">
                <div v-for="adj in activeTreatment.adjustments.slice(0, 3)" :key="adj.id" style="font-size: 11px; background: #F9FAFB; padding: 6px; border: 1px solid #E5E7EB; border-radius: 4px;">
                  <span style="font-weight: 600; color: #1F2937;">{{ formatDate(adj.adjust_date) }}</span> · 调至 <strong>{{ adj.adjusted_advancement }}mm</strong> (反馈: {{ adj.patient_feedback || '无' }})
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 历史就诊病历 Panel -->
        <div class="panel history-card" style="margin-top: 16px;">
          <div class="panel-header">
            <div class="panel-title"><AppIcon name="book" />  历史就诊病历 ({{ historyRecords.length }}次)</div>
          </div>
          <div class="panel-body" style="padding: 12px; max-height: 240px; overflow-y: auto;">
            <div v-for="r in historyRecords" :key="r.id" class="history-item" style="padding: 10px; background: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 8px; margin-bottom: 8px; cursor: pointer;" @click="showHistoryDetail(r)">
              <div style="display: flex; justify-content: space-between; font-size: 12px; color: #6B7280; margin-bottom: 4px;">
                <span><AppIcon name="calendar" />  {{ formatDate(r.visit_date) }}</span>
                <span><AppIcon name="doctor" />  {{ r.doctor_name || '—' }}</span>
              </div>
              <div style="font-size: 13px; font-weight: 600; color: #1F2937; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                诊断: {{ r.diagnosis }}
              </div>
            </div>
            <div v-if="historyRecords.length === 0" style="text-align: center; color: #9CA3AF; padding: 20px; font-size: 12px;">
              暂无历史就诊病历记录
            </div>
          </div>
        </div>
      </div>

      <!-- Right Column: Medical Record Form & Treatment Profiling -->
      <div class="column-right">
        <!-- Clinic Form Panel -->
        <div class="panel form-panel">
          <div class="panel-header">
            <div class="panel-title"><AppIcon name="pen-square" />  电子病历信息录入</div>
          </div>
          
          <div class="form-body">
            <!-- Patient Archive History -->
            <div class="emr-archive-grid" style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; padding-bottom: 16px; border-bottom: 1px dashed #E5E7EB;">
              <div class="form-group">
                <label class="form-label">既往病史 (更新至档案)</label>
                <input 
                  v-model="medicalHistory" 
                  type="text" 
                  class="form-control" 
                  placeholder="如：高血压（5年）、2型糖尿病"
                >
              </div>
              <div class="form-group">
                <label class="form-label">过敏史 (更新至档案)</label>
                <input 
                  v-model="allergyHistory" 
                  type="text" 
                  class="form-control" 
                  placeholder="如：青霉素过敏，或无过敏史"
                >
              </div>
            </div>

            <!-- Diagnosis -->
            <div class="form-group">
              <label class="form-label">
                临床诊断 <span class="required">*</span>
              </label>
              <textarea 
                v-model="diagnosis" 
                class="form-control text-area" 
                placeholder="请输入医生的临床诊断诊断结果，如 AHI 指标、严重程度等..."
                rows="4"
              ></textarea>
              <div class="template-selector">
                <span class="template-label"><AppIcon name="lightbulb" />  快速诊断模板：</span>
                <div class="template-chips">
                  <span 
                    v-for="(t, i) in diagnosisTemplates" 
                    :key="i" 
                    class="template-chip" 
                    @click="applyTemplate('diagnosis', t)"
                  >
                    模板{{ i + 1 }}
                  </span>
                </div>
              </div>
            </div>

            <!-- Prescription -->
            <div class="form-group">
              <label class="form-label">
                治疗处方 / 方案
              </label>
              <input 
                v-model="prescription" 
                type="text" 
                class="form-control" 
                placeholder="请输入治疗方案或开具处方，例如：配戴阻鼾器 HJ-MAD-03"
              >
              <div class="template-selector">
                <span class="template-label"><AppIcon name="lightbulb" />  方案模板：</span>
                <div class="template-chips">
                  <span 
                    v-for="(t, i) in prescriptionTemplates" 
                    :key="i" 
                    class="template-chip" 
                    @click="applyTemplate('prescription', t)"
                  >
                    {{ t.split(' ')[0] }}
                  </span>
                </div>
              </div>
            </div>

            <!-- Advice -->
            <div class="form-group">
              <label class="form-label">
                医嘱建议
              </label>
              <textarea 
                v-model="doctorAdvice" 
                class="form-control text-area" 
                placeholder="请输入向患者交待的日常注意事项、配戴要求和复诊建议..."
                rows="3"
              ></textarea>
              <div class="template-selector">
                <span class="template-label"><AppIcon name="lightbulb" />  常用医嘱：</span>
                <div class="template-chips">
                  <span 
                    v-for="(t, i) in adviceTemplates" 
                    :key="i" 
                    class="template-chip" 
                    @click="applyTemplate('advice', t)"
                  >
                    模板{{ i + 1 }}
                  </span>
                </div>
              </div>
            </div>

            <!-- Notes -->
            <div class="form-group">
              <label class="form-label">
                备注 (选填)
              </label>
              <input 
                v-model="note" 
                type="text" 
                class="form-control" 
                placeholder="后台备注信息，不对患者公开"
              >
            </div>
          </div>
        </div>

        <!-- 已交付设备的复诊微调 -->
        <div v-if="activeTreatment" class="panel treatment-panel">
          <!-- CASE 1: Patient already has active treatment. We support parameter adjustment! -->
          <template v-if="activeTreatment">
            <div class="panel-header">
              <div class="panel-title flex-row">
                <input 
                  id="sync-adjust" 
                  v-model="syncAdjust" 
                  type="checkbox" 
                  class="checkbox-ctrl"
                >
                <label for="sync-adjust" class="checkbox-label font-bold">
                  <AppIcon name="tool" />  同步记录物理阻鼾器参数微调 (复诊)
                </label>
              </div>
            </div>

            <div v-show="syncAdjust" class="treatment-form-body" style="padding: 16px;">
              <div class="info-alert" style="margin-bottom: 12px;">
                <AppIcon name="lightbulb" />  记录此复诊微调后，系统将更新患者当前阻鼾器的前伸调节量，并添加微调历史记录。
              </div>

              <div class="card-grid-2">
                <div class="form-group">
                  <label class="form-label">当前下颌前移量</label>
                  <input type="text" class="form-control" :value="activeTreatment.current_advancement + ' mm'" disabled style="background-color: #F3F4F6;">
                </div>

                <div class="form-group">
                  <label class="form-label">微调后下颌前伸量 (mm)</label>
                  <div style="display: flex; align-items: center; gap: 10px;">
                    <input 
                      v-model="adjustedAdvancement" 
                      type="range" 
                      min="0" 
                      max="10" 
                      step="0.5" 
                      style="flex: 1;"
                    >
                    <span class="adv-value">{{ adjustedAdvancement }} mm</span>
                  </div>
                </div>

                <div class="form-group" style="grid-column: span 2;">
                  <label class="form-label">本次配戴后患者反馈</label>
                  <select v-model="patientFeedback" class="form-control select-ctrl">
                    <option value="舒适度良好，无明显下颌酸痛或流涎">舒适度良好，无明显下颌酸痛或流涎</option>
                    <option value="轻微流涎与下颌微酸，配戴2小时后缓解">轻微流涎与下颌微酸，配戴2小时后缓解</option>
                    <option value="关节酸痛明显，早晨醒来无法完全咬合">关节酸痛明显，早晨醒来无法完全咬合</option>
                    <option value="舒适，睡眠呼吸改善，晨起无不适">舒适，睡眠呼吸改善，晨起无不适</option>
                    <option value="自定义反馈（手动填写）">自定义反馈（见下方微调说明）</option>
                  </select>
                </div>

                <div class="form-group" style="grid-column: span 2;">
                  <label class="form-label">微调操作建议/说明 (选填)</label>
                  <textarea 
                    v-model="adjustInstructions" 
                    class="form-control text-area" 
                    placeholder="请输入微调建议或操作指令，例如：增加0.5mm以改善打鼾症状..."
                    rows="2"
                  ></textarea>
                </div>

                <div class="form-group" style="grid-column: span 2;">
                  <label class="form-label">计划下一次复查/微调日期</label>
                  <input 
                    v-model="nextAdjustDate" 
                    type="date" 
                    class="form-control"
                  >
                </div>
              </div>
            </div>
          </template>


        </div>
      </div>
    </div>

    <!-- 历史电子病历详情查看弹窗 -->
    <t-dialog
      v-model:visible="historyDialogVisible"
      header="历史门诊病历详情"
      width="600px"
      :footer="null"
    >
      <div v-if="selectedHistoryRecord" class="record-detail-modal" style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.6;">
        <div class="record-detail-meta" style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid #E5E7EB;">
          <div><strong>就诊时间:</strong> {{ formatDate(selectedHistoryRecord.visit_date) }}</div>
          <div><strong>就诊门店:</strong> {{ selectedHistoryRecord.store_name }}</div>
          <div><strong>接诊医生:</strong> {{ selectedHistoryRecord.doctor_name }} ({{ selectedHistoryRecord.doctor_title || '主任医师' }})</div>
          <div><strong>就诊科室:</strong> 睡眠呼吸科</div>
        </div>
        <div style="margin-bottom: 16px;">
          <div style="font-weight: 700; color: #111827; margin-bottom: 6px;"><AppIcon name="stethoscope" /> 临床诊断：</div>
          <div style="background: #F9FAFB; padding: 12px; border-radius: 8px; border-left: 4px solid var(--primary-500); white-space: pre-wrap;">
            {{ selectedHistoryRecord.diagnosis }}
          </div>
        </div>
        <div style="margin-bottom: 16px;">
          <div style="font-weight: 700; color: #111827; margin-bottom: 6px;"><AppIcon name="pill" /> 治疗方案 / 处方：</div>
          <div style="background: #F9FAFB; padding: 12px; border-radius: 8px; border-left: 4px solid var(--success-500); white-space: pre-wrap;">
            {{ selectedHistoryRecord.prescription || '未开具处方' }}
          </div>
        </div>
        <div style="margin-bottom: 16px;">
          <div style="font-weight: 700; color: #111827; margin-bottom: 6px;"><AppIcon name="megaphone" /> 医嘱建议：</div>
          <div style="background: #F9FAFB; padding: 12px; border-radius: 8px; border-left: 4px solid #F59E0B; white-space: pre-wrap;">
            {{ selectedHistoryRecord.doctor_advice || '无' }}
          </div>
        </div>
        <div v-if="selectedHistoryRecord.note" style="margin-bottom: 16px;">
          <div style="font-weight: 700; color: #111827; margin-bottom: 6px;"><AppIcon name="file-text" /> 备注：</div>
          <div style="background: #F9FAFB; padding: 12px; border-radius: 8px; color: #6B7280; white-space: pre-wrap;">
            {{ selectedHistoryRecord.note }}
          </div>
        </div>
        <div class="mobile-dialog-actions" style="display: flex; justify-content: flex-end; margin-top: 24px;">
          <t-button theme="default" @click="historyDialogVisible = false">关闭</t-button>
        </div>
      </div>
    </t-dialog>

    <!-- 门诊额外收费并结束就诊弹窗 -->
    <t-dialog
      v-model:visible="checkoutVisible"
      header="门诊收费并结束就诊"
      width="540px"
      :footer="null"
      @cancel="closeCheckoutDialog"
      @close="closeCheckoutDialog"
    >
      <div v-if="appt" class="dialog-body-form" style="padding: 10px 0;">
        <div v-if="!checkoutSuccess">
          <div style="margin-bottom: 16px; font-size: 14px; color: #374151;">
            正在为患者 <strong>{{ appt.patient_name }}</strong> 开立收费划扣账单（收款成功后将自动保存病历并结束就诊）：
          </div>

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
            <AppIcon name="plus" /> 添加诊疗费/项目/药品
          </button>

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

          <div v-if="deliveryType === 'online'" style="background: #F9FAFB; padding: 12px; border-radius: 8px; border: 1px solid #E5E7EB; margin-bottom: 16px; display: flex; flex-direction: column; gap: 8px;">
            <div style="font-weight: 700; font-size: 12px; color: #374151;">快递收货地址</div>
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

          <div v-if="deliveryType === 'offline_pending'" style="background: #FFFBEB; padding: 12px; border-radius: 8px; border: 1px solid #FCD34D; margin-bottom: 16px; display: flex; flex-direction: column; gap: 6px;">
            <div style="font-weight: 700; font-size: 12px; color: #D97706;">缺货自提预订</div>
            <div style="font-size: 11px; color: #B45309; line-height: 1.4;">货到后系统将通过微信推送通知该患者到店自提。</div>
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

          <div style="background: #F9FAFB; padding: 14px; border-radius: 8px; margin-bottom: 20px;">
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: #4B5563;">
              <span>项目总额：</span>
              <span>¥{{ (totalChargeAmount / 100).toFixed(2) }}</span>
            </div>
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: #4B5563;">
              <span>优惠减免：</span>
              <span>- ¥{{ (discountAmount / 100).toFixed(2) }}</span>
            </div>
            <div style="display: flex; justify-content: space-between; font-size: 15px; font-weight: 700; color: #111827; border-top: 1px dashed #D1D5DB; padding-top: 8px;">
              <span>应付金额：</span>
              <span style="color: #EF4444;">¥{{ (payableChargeAmount / 100).toFixed(2) }}</span>
            </div>
          </div>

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
            <t-button v-permission="'order:add'" theme="primary" :loading="checkoutLoading" :disabled="payWaiting" @click="submitCheckout">{{ payMethod === 'wechat' ? '生成待支付订单' : '确认支付收款' }} · ¥{{ (payableChargeAmount / 100).toFixed(2) }}</t-button>
          </div>
        </div>

        <div v-else style="text-align: center; padding: 20px 0;">
          <div style="color: #22C55E; margin-bottom: 16px; display: flex; justify-content: center; align-items: center;">
            <AppIcon name="check-circle" size="48" />
          </div>
          <h3 style="font-size: 18px; font-weight: 700; color: #111827; margin: 0 0 8px 0;">收款划扣成功</h3>
          <p style="font-size: 13px; color: #6B7280; margin-bottom: 24px;">
            {{ consultationCompletedAfterPay ? '订单已支付完成，诊疗记录已保存并结束就诊，前台小票打印已就绪。' : '订单已支付完成，前台小票打印已就绪。' }}
          </p>

          <div style="background: #F9FAFB; padding: 14px; border-radius: 8px; text-align: left; font-size: 13px; color: #4B5563; margin-bottom: 24px; line-height: 1.6;">
            <div><strong>订单编号:</strong> {{ orderResult?.orderNo }}</div>
            <div><strong>结账客户:</strong> {{ orderResult?.patientName }}</div>
            <div><strong>实付金额:</strong> <span style="color: #EF4444; font-weight: 700;">¥{{ orderResult?.payable }}</span></div>
            <div><strong>支付方式:</strong> {{ orderResult?.payMethodText }}</div>
            <div><strong>交易时间:</strong> {{ orderResult?.time }}</div>
          </div>

          <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px;">
            <t-button v-permission="'medical_record:view'" theme="primary" @click="handlePrintMedicalRecord(orderResult)">
              <template #icon><AppIcon name="print" /></template>
              合并打印
            </t-button>
            <t-button v-permission="'order:print'" theme="primary" variant="outline" @click="handlePrintInvoice">
              <template #icon><AppIcon name="print" /></template>
              打印小票
            </t-button>
            <t-button v-permission="'medical_record:view'" theme="default" variant="outline" @click="handlePrintMedicalRecord()">
              <template #icon><AppIcon name="print" /></template>
              打印病历
            </t-button>
          </div>
          <div>
            <t-button theme="default" block @click="closePaidCheckout">完成</t-button>
          </div>
        </div>
      </div>
    </t-dialog>

    <!-- 保存并结束就诊完成弹窗 -->
    <t-dialog
      v-model:visible="completeSuccessVisible"
      header="就诊已完成"
      width="440px"
      :footer="null"
      @cancel="closeCompleteSuccessDialog"
    >
      <div style="text-align: center; padding: 16px 0;">
        <div style="color: #22C55E; margin-bottom: 14px; display: flex; justify-content: center; align-items: center;">
          <AppIcon name="check-circle" size="48" />
        </div>
        <h3 style="font-size: 18px; font-weight: 700; color: #111827; margin: 0 0 8px 0;">诊疗记录已保存并结束就诊</h3>
        <p style="font-size: 13px; color: #6B7280; margin-bottom: 22px;">
          患者 {{ appt?.patient_name || '' }} 的本次电子病历与医嘱已归档，可直接打印本次病历。
        </p>
        <div class="mobile-dialog-actions" style="display: flex; justify-content: center; gap: 10px; flex-wrap: wrap;">
          <t-button v-permission="'medical_record:view'" theme="primary" @click="handlePrintMedicalRecord()">
            <template #icon><AppIcon name="print" /></template>
            打印本次病历
          </t-button>
          <t-button theme="default" @click="closeCompleteSuccessDialog">完成并返回</t-button>
        </div>
      </div>
    </t-dialog>
  </div>
</template>

<style scoped>

.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80px 0;
  color: #6B7280;
}

.spinner {
  width: 40px;
  height: 40px;
  border: 4px solid #E5E7EB;
  border-top-color: var(--primary-500);
  border-radius: 50%;
  animation: spin 1s linear infinite;
  margin-bottom: 16px;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.workspace-body {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

.column-left, .column-right {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.panel {
  background: #FFF;
  border: 1px solid #E5E7EB;
  border-radius: 12px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  padding: 20px;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: 1px solid #F3F4F6;
  padding-bottom: 12px;
  margin-bottom: 16px;
}

.panel-title {
  font-size: 15px;
  font-weight: 700;
  color: #1F2937;
}

.flex-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.checkbox-ctrl {
  width: 16px;
  height: 16px;
  cursor: pointer;
}

.checkbox-label {
  cursor: pointer;
  user-select: none;
  font-size: 15px;
}

.font-bold {
  font-weight: 600;
}

.font-error {
  color: #EF4444;
  font-weight: 600;
}

.tag {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
}
.tag-blue {
  background-color: #EFF6FF;
  color: #2563EB;
}

.info-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.info-item {
  border-bottom: 1px dashed #F3F4F6;
  padding-bottom: 8px;
}

.info-label {
  font-size: 12px;
  color: #9CA3AF;
  margin-bottom: 4px;
}

.info-value {
  font-size: 14px;
  color: #374151;
}

.symptom-section {
  background: #F9FAFB;
  border-radius: 8px;
  padding: 12px;
  margin-top: 16px;
  border-left: 4px solid var(--primary-400);
}

.symptom-title {
  font-size: 13px;
  font-weight: 600;
  color: #4B5563;
  margin-bottom: 4px;
}

.symptom-desc {
  font-size: 13px;
  color: #6B7280;
  line-height: 1.5;
}

.reports-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.report-box {
  border-radius: 10px;
  padding: 16px;
  border: 1px solid #E5E7EB;
}

.ess-box {
  background: #F0Fdf4;
  border-color: #Bbf7d0;
}

.snore-box {
  background: #F7fee7;
  border-color: #E2fec7;
}

.report-box-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 14px;
  font-weight: 700;
  color: #1F2937;
  margin-bottom: 12px;
}

.score-badge {
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
}

.score-badge.red {
  background: #FEE2E2;
  color: #EF4444;
}

.score-badge.green {
  background: #D1FAE5;
  color: #059669;
}

.risk-badge {
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
}

.risk-badge.high {
  background: #FFE4E6;
  color: #E11D48;
}

.risk-badge.medium {
  background: #FEF3C7;
  color: #D97706;
}

.risk-badge.low {
  background: #D1FAE5;
  color: #059669;
}

.report-box-content {
  font-size: 13px;
  color: #4B5563;
  line-height: 1.6;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  background: rgba(255, 255, 255, 0.6);
  padding: 10px;
  border-radius: 8px;
  margin-bottom: 10px;
}

.metric-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.metric-lbl {
  font-size: 11px;
  color: #6b7280;
  margin-bottom: 2px;
}

.metric-val {
  font-size: 13px;
  font-weight: 700;
  color: #111827;
}

.metric-desc {
  font-size: 12px;
  color: #6B7280;
}

.report-empty {
  padding: 14px;
  background: #F9FAFB;
  border: 1px dashed #D1D5DB;
  border-radius: 8px;
  text-align: center;
  font-size: 12px;
  color: #9CA3AF;
}

.form-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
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
}

.form-control {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  box-sizing: border-box;
  font-size: 14px;
  color: #1F2937;
  outline: none;
  background-color: #FFF;
  transition: border-color 0.15s ease-in-out;
}
.form-control:focus {
  border-color: var(--primary-500);
}

.text-area {
  font-family: inherit;
  resize: vertical;
}

.select-ctrl {
  height: 38px;
  cursor: pointer;
}

.template-selector {
  margin-top: 4px;
}

.template-label {
  font-size: 11px;
  color: #6B7280;
}

.template-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.template-chip {
  background: #E5E7EB;
  color: #4B5563;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s ease-in-out;
}
.template-chip:hover {
  background: var(--primary-100);
  color: var(--primary-600);
}

.info-alert {
  background-color: #EFF6FF;
  border-left: 4px solid var(--primary-500);
  color: #1E40AF;
  padding: 10px;
  font-size: 12px;
  border-radius: 0 6px 6px 0;
  margin-bottom: 16px;
  line-height: 1.5;
}

.adv-value {
  font-size: 14px;
  font-weight: 700;
  color: var(--primary-600);
  min-width: 50px;
  text-align: right;
}

.form-hint {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: #6B7280;
}
.form-hint.danger {
  color: #DC2626;
}

.card-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

.btn {
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease-in-out;
  border: 1px solid transparent;
  outline: none;
}

.btn-primary:disabled {
  background: var(--primary-500);
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-outline {
  background: transparent;
  border-color: #D1D5DB;
  color: #374151;
}
.btn-outline:hover {
  background: #F3F4F6;
  border-color: #9CA3AF;
}
.btn-warning {
  background: #F59E0B;
  border-color: #F59E0B;
  color: #FFFFFF;
}
.btn-warning:hover:not(:disabled) {
  background: #D97706;
  border-color: #D97706;
}
.btn-warning:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn-add-item {
  width: 100%;
  padding: 8px;
  border: 1px dashed #D1D5DB;
  background: #F9FAFB;
  color: #4B5563;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-add-item:hover {
  border-color: #3B6BF5;
  color: #3B6BF5;
  background: #EFF6FF;
}
.btn-text-del {
  color: #EF4444;
  background: none;
  border: none;
  font-size: 12px;
  cursor: pointer;
}
.pay-method-label {
  padding: 6px 14px;
  border: 1px solid #E5E7EB;
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
  color: #4B5563;
  transition: all 0.2s;
}
.pay-method-label.active {
  border-color: #3B6BF5;
  background: #EFF6FF;
  color: #3B6BF5;
  font-weight: 600;
}

@media (max-width: 768px) {
  .page-container,
  .workspace-body,
  .column-left,
  .column-right,
  .panel,
  .info-item,
  .report-box,
  .report-empty,
  .form-group,
  .history-item {
    min-width: 0 !important;
    max-width: 100% !important;
    box-sizing: border-box !important;
  }

  .workspace-body,
  .column-left,
  .column-right {
    width: 100% !important;
    gap: 12px !important;
  }

  .panel {
    width: 100% !important;
    padding: 14px !important;
    margin-top: 0 !important;
    border-radius: 14px !important;
  }

  .panel-header {
    padding: 0 0 10px 0 !important;
    margin-bottom: 12px !important;
  }

  .panel-body,
  .treatment-form-body {
    padding: 0 !important;
    max-height: none !important;
  }

  .history-item:last-child {
    margin-bottom: 0 !important;
  }

  .emr-layout,
  .card-grid-2,
  .patient-strip,
  .eval-grid,
  .vitals-grid,
  .emr-archive-grid {
    grid-template-columns: 1fr !important;
    gap: 12px !important;
  }

  .card-grid-2 > * {
    grid-column: 1 / -1 !important;
  }

  .emr-archive-grid {
    margin-bottom: 12px !important;
    padding-bottom: 12px !important;
  }

  .info-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 10px 12px !important;
  }

  .emr-vitals-grid,
  .metric-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 8px !important;
  }

  .emr-vitals-grid > div:last-child {
    grid-column: 1 / -1;
  }

  .reports-container {
    gap: 10px !important;
  }

  .report-box {
    padding: 12px !important;
  }

  .report-box-title {
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
  }

  .report-empty {
    padding: 12px !important;
    line-height: 1.5;
    word-break: break-word;
  }

  .form-body {
    gap: 12px !important;
  }

  .form-control {
    min-height: 38px;
    font-size: 14px;
    border-radius: 8px;
  }

  .text-area {
    min-height: 84px;
  }

  .template-chips {
    gap: 8px;
  }

  .template-chip {
    padding: 4px 10px;
    font-size: 12px;
  }

  .mobile-detail-actions .btn {
    padding: 0 10px !important;
    font-size: 13px !important;
  }

  .record-detail-meta {
    grid-template-columns: 1fr !important;
    gap: 8px !important;
    padding: 10px 12px !important;
    margin-bottom: 14px !important;
    background: #F8FAFC;
    border: 1px solid #EEF2F7 !important;
    border-radius: 8px;
    font-size: 13px;
  }

  .record-detail-meta > div {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    text-align: right;
  }

  .record-detail-meta > div > strong {
    color: #6B7280;
    font-weight: 500;
    flex-shrink: 0;
  }
}
</style>
