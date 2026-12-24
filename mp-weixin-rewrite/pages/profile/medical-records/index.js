"use strict";
const api = require("../../../api/index.js");
const { formatChinaDateTime } = require("../../../common/utils/date-time.js");

const MEMBER_LABEL_MAP = {
  self: "本人",
  spouse: "配偶",
  child: "子女",
  parent: "父母",
  sibling: "兄弟姐妹",
  other: "其他",
};

const RECORD_TYPE_MAP = {
  first: { label: "初诊", color: "#3B6BF5" },
  followup: { label: "复诊", color: "#1A9D5C" },
  adjust: { label: "调整", color: "#F59E0B" },
};

function formatDateTimeText(value) {
  if (!value) return "";
  return formatChinaDateTime(value, false);
}

Page({
  data: {
    loading: true,
    loadingMore: false,
    hasLoaded: false,
    hasMore: false,
    page: 1,
    members: [],
    memberOptions: [],
    memberIndex: 0,
    selectedPatientId: "",
    records: [],
  },

  onLoad(options) {
    if (options.patientId) this.setStoragePatientId(options.patientId);
    this._notificationRecordId=/^\d+$/.test(String(options.recordId || '')) ? String(options.recordId) : '';
  },

  onShow() {
    this.loadPage({ silent: this.data.hasLoaded });
  },

  getStoragePatientId() {
    return wx.getStorageSync("selected_medical_record_patient_id") || "";
  },

  setStoragePatientId(patientId) {
    if (patientId) {
      wx.setStorageSync("selected_medical_record_patient_id", String(patientId));
    } else {
      wx.removeStorageSync("selected_medical_record_patient_id");
    }
  },

  onReachBottom() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.loadPage({ silent: true, append: true });
  },

  async loadPage(options = {}) {
    const silent = !!options.silent;
    const append = !!options.append;
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 20;

    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true });
    }
    try {
      let members = this.data.members;
      let memberOptions = this.data.memberOptions;
      let memberIndex = this.data.memberIndex;
      let selectedPatientId = this.data.selectedPatientId;

      if (!append) {
        const memberRes = await api.getFamilyMembers();
        members = (memberRes.data && memberRes.data.list) || memberRes.list || [];
        selectedPatientId = this.getStoragePatientId();
        if (!selectedPatientId || !members.some((item) => String(item.id) === String(selectedPatientId))) {
          const selfMember = members.find((item) => item.relation === "self") || members[0] || null;
          selectedPatientId = selfMember ? String(selfMember.id) : "";
          this.setStoragePatientId(selectedPatientId);
        }
        memberOptions = members.map((item) => {
          const label = MEMBER_LABEL_MAP[item.relation] || "成员";
          const displayName = item.displayName || item.name || "";
          return displayName ? `${displayName}（${label}）` : label;
        });
        memberIndex = Math.max(0, members.findIndex((item) => String(item.id) === String(selectedPatientId)));
      }

      const query = { page: nextPage, pageSize: PAGE_SIZE };
      if (selectedPatientId) {
        query.patientId = selectedPatientId;
      }
      const recordRes = await api.getMedicalRecords(query);
      const rawRecords = (recordRes.data && recordRes.data.list) || recordRes.list || [];
      const incoming = rawRecords.map((item) => {
        const typeMeta = RECORD_TYPE_MAP[item.type] || RECORD_TYPE_MAP.first;
        return {
          id: String(item.id),
          patientName: item.patientName || "",
          visitDate: item.visitDate || "",
          visitDateText: formatDateTimeText(item.visitDate),
          doctorName: item.doctorName || "",
          hospital: item.hospital || item.storeName || "",
          diagnosis: item.diagnosis || "",
          prescription: item.prescription || "",
          note: item.note || "",
          typeLabel: typeMeta.label,
          typeColor: typeMeta.color,
          typeBg: `${typeMeta.color}18`,
        };
      });
      const existing = append ? this.data.records : [];
      const existingIds = new Set(existing.map((item) => item.id));
      const records = append
        ? existing.concat(incoming.filter((item) => !existingIds.has(item.id)))
        : incoming;
      const payload = (recordRes && recordRes.data) || {};
      const total = Number(payload.total || 0);
      const hasMore = typeof payload.hasMore === 'boolean'
        ? payload.hasMore
        : (total > 0 ? records.length < total : incoming.length >= PAGE_SIZE);

      this.setData({
        hasLoaded: true,
        members,
        memberOptions,
        memberIndex,
        selectedPatientId,
        records,
        page: nextPage,
        hasMore,
        loading: false,
        loadingMore: false,
      }, () => { if (!append) this.focusNotificationRecord(); });
    } catch (err) {
      console.error("加载病历档案失败", err);
      wx.showToast({ title: err.message || "加载病历档案失败", icon: "none" });
      if (!append && !this.data.hasLoaded) {
        this.setData({ records: [], loading: false, loadingMore: false, hasMore: false });
      } else {
        this.setData({ loading: false, loadingMore: false });
      }
    }
  },

  async onMemberChange(event) {
    const nextIndex = Number(event.detail.value || 0);
    const nextMember = this.data.members[nextIndex];
    if (!nextMember) return;
    this.setStoragePatientId(nextMember.id);
    await this.loadPage();
  },

  focusNotificationRecord() {
    const id=this._notificationRecordId;
    if(!id || this._recordFocused)return;
    this._recordFocused=true;
    if(!this.data.records.some(record=>record.id===id)) {
      wx.showToast({title:'该病历已删除或暂不可查看',icon:'none'});
      return;
    }
    this.setData({highlightRecordId:id},()=>wx.pageScrollTo({selector:'#record-'+id,offsetTop:-100,duration:250}));
  },
});
