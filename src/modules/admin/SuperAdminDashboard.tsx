import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  History,
  Infinity as InfinityIcon,
  Layers,
  LogOut,
  Mail,
  Plus,
  Power,
  RefreshCw,
  Search,
  Shield,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { AppRelease, AuthUser, CustomerStore, LicenseHistoryItem, SystemModule } from '../../core/types';

interface SuperAdminDashboardProps {
  user: AuthUser;
  onLogout: () => void;
}

const DEFAULT_PERMISSIONS = {
  pos: true,
  products: true,
  purchases: true,
  inventory: true,
  suppliers: true,
  expenses: true,
  reports: true,
  cancelSale: true,
  returns: true,
  barcodes: true,
  notifications: true,
  settings: true,
};

const PERMISSION_LABELS: Record<string, string> = {
  pos: 'الكاشير ونقطة البيع',
  products: 'إدارة المنتجات / الأدوية',
  purchases: 'إدارة المشتريات',
  inventory: 'المخزون والجرد',
  suppliers: 'الموردون والديون',
  expenses: 'المصروفات',
  reports: 'التقارير والأرباح',
  cancelSale: 'إلغاء الفواتير',
  returns: 'تنفيذ المرتجعات السريعة',
  barcodes: 'توليد الباركود والملصقات',
  notifications: 'مركز الإشعارات الذكي',
  settings: 'الإعدادات والنسخ الاحتياطي',
};

type DurationType = 'months' | 'years' | 'permanent' | 'custom';
type StatusFilter = 'all' | 'active' | 'expiring_soon' | 'expired' | 'permanent' | 'suspended';

export const SuperAdminDashboard: React.FC<SuperAdminDashboardProps> = ({ user, onLogout }) => {
  const [tab, setTab] = useState<'customers' | 'modules'>('customers');
  const [stores, setStores] = useState<CustomerStore[]>([]);
  const [modules, setModules] = useState<SystemModule[]>([]);
  const [releases, setReleases] = useState<AppRelease[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Create customer modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [form, setForm] = useState({
    storeName: '',
    ownerName: '',
    email: '',
    phone: '',
    systemType: 'food',
    allowedModules: ['food'] as string[],
    licenseDurationType: 'months' as DurationType,
    licenseDurationValue: 12,
    customExpiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
    offlineGraceHours: 72,
    permissions: { ...DEFAULT_PERMISSIONS },
  });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Edit user allowed modules modal
  const [modulesModalStore, setModulesModalStore] = useState<CustomerStore | null>(null);
  const [selectedEditModules, setSelectedEditModules] = useState<string[]>([]);
  const [selectedDefaultModule, setSelectedDefaultModule] = useState<string>('');
  const [modulesModalError, setModulesModalError] = useState<string | null>(null);
  const [savingModules, setSavingModules] = useState(false);

  // Email service status (safe non-secret metadata)
  const [emailStatus, setEmailStatus] = useState<{
    configured: boolean;
    provider: 'smtp' | 'resend' | null;
    fromName: string;
    fromEmailMasked: string | null;
    missingVars: string[];
  } | null>(null);

  // Pre-registration / OTP dispatch status modal
  const [otpModal, setOtpModal] = useState<{
    storeId: number;
    storeName: string;
    emailMasked: string;
    preRegisteredOnly?: boolean;
    otpExpiresAt?: string;
    expiryMinutes?: number;
    sent: boolean;
    configured: boolean;
    provider: 'smtp' | 'resend' | null;
    error: string | null;
    resendCooldown: number;
  } | null>(null);
  const [resendingOtpStoreId, setResendingOtpStoreId] = useState<number | null>(null);

  // License edit / renewal modal
  const [editingStore, setEditingStore] = useState<CustomerStore | null>(null);
  const [editDurationType, setEditDurationType] = useState<DurationType>('months');
  const [editDurationValue, setEditDurationValue] = useState(12);
  const [editLicenseDate, setEditLicenseDate] = useState('');
  const [editRenewFromCurrent, setEditRenewFromCurrent] = useState(true);
  const [editNotes, setEditNotes] = useState('');
  const [editGraceHours, setEditGraceHours] = useState(72);
  const [editSystemType, setEditSystemType] = useState('food');
  const [editPermissions, setEditPermissions] = useState<Record<string, boolean>>({ ...DEFAULT_PERMISSIONS });
  const [savingLicense, setSavingLicense] = useState(false);

  // License history modal
  const [historyStore, setHistoryStore] = useState<CustomerStore | null>(null);
  const [historyItems, setHistoryItems] = useState<LicenseHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // New module / release forms
  const [releaseForm, setReleaseForm] = useState({
    moduleCode: 'food',
    version: '1.0.1',
    releaseNotes: '',
    isMandatory: false,
  });
  const [newModuleForm, setNewModuleForm] = useState({
    code: '',
    nameAr: '',
    descriptionAr: '',
    version: '0.1.0',
    isActive: false,
  });
  const [feedback, setFeedback] = useState<string | null>(null);

  // Accounts database backup & restore modal
  const [showAccountsBackupModal, setShowAccountsBackupModal] = useState(false);
  const [backupSnapshots, setBackupSnapshots] = useState<
    Array<{
      filename: string;
      sizeBytes: number;
      createdAt: string;
      reason: string;
      storesCount: number;
      usersCount: number;
    }>
  >([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const restoreFileRef = useRef<HTMLInputElement | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const [data, mailStat] = await Promise.all([
        apiRequest<{
          stores: CustomerStore[];
          modules: SystemModule[];
          releases: AppRelease[];
        }>('/api/admin/overview'),
        apiRequest<{
          configured: boolean;
          provider: 'smtp' | 'resend' | null;
          fromName: string;
          fromEmailMasked: string | null;
          missingVars: string[];
        }>('/api/admin/email-status').catch(() => null),
      ]);
      setStores(data.stores);
      setModules(data.modules);
      setReleases(data.releases);
      if (mailStat) setEmailStatus(mailStat);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'تعذر تحميل البيانات.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!otpModal || otpModal.resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setOtpModal((prev) =>
        prev ? { ...prev, resendCooldown: Math.max(0, prev.resendCooldown - 1) } : null
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpModal?.resendCooldown]);

  const getStoreLicenseStatus = (s: CustomerStore) => {
    const isPerm = Boolean(s.is_permanent) || s.license_duration_type === 'permanent';
    if (s.status === 'suspended') return 'suspended';
    if (isPerm) return 'permanent';
    const msLeft = new Date(s.license_expires_at).getTime() - Date.now();
    if (msLeft <= 0) return 'expired';
    if (msLeft <= 15 * 86_400_000) return 'expiring_soon';
    return 'active';
  };

  const filteredStores = useMemo(() => {
    return stores.filter((s) => {
      const st = getStoreLicenseStatus(s);
      if (statusFilter === 'active' && s.status !== 'active') return false;
      if (statusFilter === 'suspended' && s.status !== 'suspended') return false;
      if (statusFilter === 'expiring_soon' && st !== 'expiring_soon') return false;
      if (statusFilter === 'expired' && st !== 'expired') return false;
      if (statusFilter === 'permanent' && st !== 'permanent') return false;

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          s.name.toLowerCase().includes(q) ||
          s.owner_name.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q) ||
          s.phone.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [stores, statusFilter, search]);

  const stats = useMemo(() => {
    const active = stores.filter((s) => s.status === 'active').length;
    const suspended = stores.filter((s) => s.status === 'suspended').length;
    const permanentCount = stores.filter((s) => Boolean(s.is_permanent) || s.license_duration_type === 'permanent').length;
    const expiringOrExpired = stores.filter((s) => {
      const st = getStoreLicenseStatus(s);
      return st === 'expiring_soon' || st === 'expired';
    }).length;
    return {
      total: stores.length,
      active,
      suspended,
      permanentCount,
      expiringOrExpired,
    };
  }, [stores]);

  const moduleNameByCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of modules) map.set(m.code, m.name_ar);
    return map;
  }, [modules]);

  const toggleCreateModule = (code: string) => {
    setForm((prev) => {
      const exists = prev.allowedModules.includes(code);
      const next = exists
        ? prev.allowedModules.filter((c) => c !== code)
        : [...prev.allowedModules, code];
      const nextDefault = next.includes(prev.systemType) ? prev.systemType : next[0] || '';
      return { ...prev, allowedModules: next, systemType: nextDefault };
    });
    setFormError(null);
  };

  const openModulesModal = (store: CustomerStore) => {
    const initial =
      Array.isArray(store.allowed_modules) && store.allowed_modules.length > 0
        ? [...store.allowed_modules]
        : [];
    setModulesModalStore(store);
    setSelectedEditModules(initial);
    setSelectedDefaultModule(
      initial.includes(store.system_type) ? store.system_type : initial[0] || ''
    );
    setModulesModalError(null);
  };

  const toggleEditModule = (code: string) => {
    setSelectedEditModules((prev) => {
      const exists = prev.includes(code);
      const next = exists ? prev.filter((c) => c !== code) : [...prev, code];
      if (!next.includes(selectedDefaultModule)) {
        setSelectedDefaultModule(next[0] || '');
      }
      return next;
    });
    setModulesModalError(null);
  };

  const handleSaveUserModules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modulesModalStore) return;
    if (selectedEditModules.length === 0) {
      setModulesModalError('يجب تحديد منظومة واحدة على الأقل للمستخدم. لا يمكن حفظ حساب بدون منظومات.');
      return;
    }
    setSavingModules(true);
    setModulesModalError(null);
    try {
      await apiRequest(`/api/admin/customers/${modulesModalStore.id}/modules`, {
        method: 'PATCH',
        body: JSON.stringify({
          allowedModules: selectedEditModules,
          defaultModule: selectedDefaultModule || selectedEditModules[0],
        }),
      });
      setModulesModalStore(null);
      setFeedback('تم تحديث المنظومات المسموح بها للمستخدم وتطبيق الصلاحيات فوراً.');
      await loadOverview();
    } catch (err) {
      setModulesModalError(err instanceof Error ? err.message : 'تعذر تحديث صلاحيات المنظومات.');
    } finally {
      setSavingModules(false);
    }
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.allowedModules || form.allowedModules.length === 0) {
      setFormError('يجب تحديد منظومة واحدة على الأقل للمستخدم قبل حفظ الحساب أو إرسال رمز التحقق.');
      return;
    }
    setSubmitting(true);
    try {
      const defaultSystemType = form.allowedModules.includes(form.systemType)
        ? form.systemType
        : form.allowedModules[0];
      const res = await apiRequest<{
        store: CustomerStore;
        userId: number;
        emailMasked: string;
        preRegisteredOnly?: boolean;
        otpExpiresAt?: string;
        expiryMinutes?: number;
        resendAfterSeconds?: number;
        emailDelivery: {
          sent: boolean;
          skippedPreRegistration?: boolean;
          configured: boolean;
          provider: 'smtp' | 'resend' | null;
          error: string | null;
        };
      }>('/api/admin/customers', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          systemType: defaultSystemType,
          allowedModules: form.allowedModules,
          customExpiresAt:
            form.licenseDurationType === 'custom' && form.customExpiresAt
              ? new Date(form.customExpiresAt + 'T23:59:59Z').toISOString()
              : undefined,
        }),
      });
      setShowCreateModal(false);
      setForm({
        storeName: '',
        ownerName: '',
        email: '',
        phone: '',
        systemType: 'food',
        allowedModules: ['food'],
        licenseDurationType: 'months',
        licenseDurationValue: 12,
        customExpiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
        offlineGraceHours: 72,
        permissions: { ...DEFAULT_PERMISSIONS },
      });
      setOtpModal({
        storeId: res.store.id,
        storeName: res.store.name,
        emailMasked: res.emailMasked,
        preRegisteredOnly: Boolean(res.preRegisteredOnly || res.emailDelivery.skippedPreRegistration),
        otpExpiresAt: res.otpExpiresAt,
        expiryMinutes: res.expiryMinutes,
        sent: res.emailDelivery.sent,
        configured: res.emailDelivery.configured,
        provider: res.emailDelivery.provider,
        error: res.emailDelivery.error,
        resendCooldown: res.resendAfterSeconds || 0,
      });
      await loadOverview();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'فشل إنشاء العميل.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (store: CustomerStore) => {
    const nextStatus = store.status === 'active' ? 'suspended' : 'active';
    await apiRequest(`/api/admin/customers/${store.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadOverview();
  };

  const handleResendOtp = async (storeId: number, storeName: string) => {
    setResendingOtpStoreId(storeId);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        storeName: string;
        emailMasked: string;
        otpExpiresAt: string;
        expiryMinutes: number;
        resendAfterSeconds: number;
        emailDelivery: {
          sent: boolean;
          configured: boolean;
          provider: 'smtp' | 'resend' | null;
          error: string | null;
        };
      }>(`/api/admin/customers/${storeId}/resend-otp`, { method: 'POST' });
      setOtpModal({
        storeId,
        storeName: res.storeName || storeName,
        emailMasked: res.emailMasked,
        otpExpiresAt: res.otpExpiresAt,
        expiryMinutes: res.expiryMinutes || 10,
        sent: res.emailDelivery.sent,
        configured: res.emailDelivery.configured,
        provider: res.emailDelivery.provider,
        error: res.emailDelivery.error,
        resendCooldown: res.resendAfterSeconds || 60,
      });
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'تعذر إعادة إرسال رمز التحقق.');
    } finally {
      setResendingOtpStoreId(null);
    }
  };

  const openEditLicense = (store: CustomerStore) => {
    setEditingStore(store);
    const durType = (store.license_duration_type as DurationType) || (store.is_permanent ? 'permanent' : 'months');
    setEditDurationType(durType === 'permanent' ? 'permanent' : durType === 'years' ? 'years' : durType === 'custom' ? 'custom' : 'months');
    setEditDurationValue(store.license_duration_value || 12);
    setEditLicenseDate(
      typeof store.license_expires_at === 'string' && store.license_expires_at
        ? store.license_expires_at.slice(0, 10)
        : new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10)
    );
    setEditRenewFromCurrent(true);
    setEditNotes('');
    setEditGraceHours(store.offline_grace_hours || 72);
    setEditSystemType(store.system_type);
    try {
      setEditPermissions({ ...DEFAULT_PERMISSIONS, ...JSON.parse(store.permissions_json || '{}') });
    } catch {
      setEditPermissions({ ...DEFAULT_PERMISSIONS });
    }
  };

  const handleSaveLicenseEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStore) return;
    setSavingLicense(true);
    try {
      await apiRequest(`/api/admin/customers/${editingStore.id}/license`, {
        method: 'PATCH',
        body: JSON.stringify({
          durationType: editDurationType,
          durationValue: editDurationType === 'permanent' ? 0 : editDurationValue,
          licenseExpiresAt:
            editDurationType === 'custom' && editLicenseDate
              ? new Date(editLicenseDate + 'T23:59:59Z').toISOString()
              : undefined,
          renewFromCurrent: editRenewFromCurrent,
          notes: editNotes.trim(),
          offlineGraceHours: editGraceHours,
          systemType: editSystemType,
          permissions: editPermissions,
        }),
      });
      setEditingStore(null);
      setFeedback('تم تحديث الترخيص والصلاحيات بنجاح دون أي مساس ببيانات العميل.');
      await loadOverview();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'تعذر تحديث الترخيص.');
    } finally {
      setSavingLicense(false);
    }
  };

  const openHistoryModal = async (store: CustomerStore) => {
    setHistoryStore(store);
    setLoadingHistory(true);
    try {
      const list = await apiRequest<LicenseHistoryItem[]>(`/api/admin/customers/${store.id}/license-history`);
      setHistoryItems(list);
    } catch {
      setHistoryItems([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handlePublishRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/admin/releases', {
      method: 'POST',
      body: JSON.stringify(releaseForm),
    });
    setReleaseForm({ ...releaseForm, releaseNotes: '' });
    setFeedback('تم نشر التحديث الجديد وتحديث رقم الإصدار.');
    await loadOverview();
  };

  const handleCreateModule = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/admin/modules', {
      method: 'POST',
      body: JSON.stringify(newModuleForm),
    });
    setNewModuleForm({ code: '', nameAr: '', descriptionAr: '', version: '0.1.0', isActive: false });
    setFeedback('تم حفظ تعريف المنظومة الجديدة في سجل الأنظمة.');
    await loadOverview();
  };

  const loadBackupSnapshots = useCallback(async () => {
    setLoadingSnapshots(true);
    try {
      const res = await apiRequest<{
        snapshots: Array<{
          filename: string;
          sizeBytes: number;
          createdAt: string;
          reason: string;
          storesCount: number;
          usersCount: number;
        }>;
      }>('/api/admin/accounts-backup/snapshots');
      setBackupSnapshots(res.snapshots || []);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'تعذر تحميل قائمة النسخ الاحتياطية.');
    } finally {
      setLoadingSnapshots(false);
    }
  }, []);

  const openAccountsBackupModal = () => {
    setBackupMsg(null);
    setBackupError(null);
    setShowAccountsBackupModal(true);
    void loadBackupSnapshots();
  };

  const handleExportAccountsBackup = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    setBackupError(null);
    try {
      const payload = await apiRequest<{
        exportedAt: string;
        counts: { stores: number; users: number; permissions: number };
      }>('/api/admin/accounts-backup/export');
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `accounts-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupMsg(
        `تم تنزيل نسخة احتياطية كاملة للحسابات (${payload.counts.users} مستخدم، ${payload.counts.stores} منشأة).`
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleCreateAccountsSnapshot = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    setBackupError(null);
    try {
      const res = await apiRequest<{
        snapshot: { filename: string; usersCount: number; storesCount: number };
      }>('/api/admin/accounts-backup/snapshot', { method: 'POST' });
      setBackupMsg(
        `تم حفظ نسخة احتياطية على الخادم بنجاح (${res.snapshot.usersCount} مستخدم، ${res.snapshot.storesCount} منشأة).`
      );
      await loadBackupSnapshots();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'تعذر حفظ النسخة الاحتياطية.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreSnapshot = async (filename: string) => {
    setBackupBusy(true);
    setBackupMsg(null);
    setBackupError(null);
    try {
      const res = await apiRequest<{
        result: { storesAdded: number; storesUpdated: number; usersAdded: number; usersUpdated: number; permissionsRestored: number };
      }>('/api/admin/accounts-backup/restore-snapshot', {
        method: 'POST',
        body: JSON.stringify({ filename }),
      });
      const r = res.result;
      setBackupMsg(
        `تمت الاستعادة بنجاح: +${r.usersAdded} مستخدم جديد (${r.usersUpdated} محدّث)، +${r.storesAdded} منشأة جديدة (${r.storesUpdated} محدّثة)، ${r.permissionsRestored} صلاحية.`
      );
      await loadOverview();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'تعذر استعادة النسخة الاحتياطية.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupBusy(true);
    setBackupMsg(null);
    setBackupError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const res = await apiRequest<{
        result: { storesAdded: number; storesUpdated: number; usersAdded: number; usersUpdated: number; permissionsRestored: number };
      }>('/api/admin/accounts-backup/restore', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      const r = res.result;
      setBackupMsg(
        `تم استيراد واستعادة الملف بنجاح: +${r.usersAdded} مستخدم جديد (${r.usersUpdated} محدّث)، +${r.storesAdded} منشأة جديدة (${r.storesUpdated} محدّثة).`
      );
      await loadOverview();
      await loadBackupSnapshots();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'ملف النسخة الاحتياطية غير صالح أو تعذرت الاستعادة.');
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="h-screen overflow-hidden bg-[#0B1120] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="h-16 shrink-0 bg-[#0F172A] border-b border-slate-800 px-6 flex items-center justify-between gap-8">
        <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
          <Shield className="w-5 h-5 text-blue-400" />
          <span className="font-bold text-white text-base">لوحة المدير الرئيسي</span>
        </div>

        <nav className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('customers')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'customers'
                ? 'bg-blue-600 text-white'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            العملاء والتراخيص
          </button>
          <button
            type="button"
            onClick={() => setTab('modules')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'modules'
                ? 'bg-blue-600 text-white'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            النسخ والتحديثات والأنظمة
          </button>
        </nav>

        <div className="flex items-center gap-4 shrink-0">
          <span className="text-xs text-slate-400 hidden md:inline">{user.email}</span>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 text-sm cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>خروج</span>
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-y-auto scroll-clean">
        <div className="max-w-7xl w-full mx-auto p-6 pb-10 space-y-6">
        {feedback && (
          <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-sm flex items-center justify-between">
            <span>{feedback}</span>
            <button type="button" onClick={() => setFeedback(null)} className="text-emerald-300 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {emailStatus && !emailStatus.configured && (
          <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-700/70 text-amber-200 text-xs flex items-start gap-2.5 leading-relaxed">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <div>
              <span className="font-bold">تنبيه إعداد البريد الإلكتروني: </span>
              خدمة إرسال رموز التحقق (OTP) غير مفعّلة على الخادم بعد. يرجى ضبط متغيرات البيئة المطلوبة في الخادم (
              <span dir="ltr" className="font-mono-num text-amber-300">
                SMTP_HOST / SMTP_USER / SMTP_PASS
              </span>{' '}
              أو{' '}
              <span dir="ltr" className="font-mono-num text-amber-300">
                RESEND_API_KEY + EMAIL_FROM
              </span>
              ) ليصل رمز التحقق فعلياً إلى بريد أصحاب المحلات.
            </div>
          </div>
        )}

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400 mb-1">إجمالي العملاء والنسخ</div>
            <div className="text-2xl font-bold text-white font-mono-num">{stats.total}</div>
          </div>
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400 mb-1">الحسابات النشطة</div>
            <div className="text-2xl font-bold text-emerald-400 font-mono-num">{stats.active}</div>
          </div>
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400 mb-1">التراخيص الدائمة</div>
            <div className="text-2xl font-bold text-blue-400 font-mono-num">{stats.permanentCount}</div>
          </div>
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400 mb-1">منتهية / قاربت على الانتهاء / موقفة</div>
            <div className="text-2xl font-bold text-red-400 font-mono-num">
              {stats.expiringOrExpired + stats.suspended}
            </div>
          </div>
        </div>

        {tab === 'customers' ? (
          <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 flex-1 min-w-[240px] flex-wrap">
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="بحث باسم المحل، العميل، Gmail، الهاتف..."
                    className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1 p-1 bg-[#0B1120] rounded-lg border border-slate-800 flex-wrap">
                  {(
                    [
                      { id: 'all', label: 'الكل' },
                      { id: 'active', label: 'النشطون' },
                      { id: 'permanent', label: 'الدائم' },
                      { id: 'expiring_soon', label: 'قرب الانتهاء' },
                      { id: 'expired', label: 'منتهي' },
                      { id: 'suspended', label: 'موقوف' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setStatusFilter(st.id)}
                      className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer font-medium ${
                        statusFilter === st.id
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={openAccountsBackupModal}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
                  title="النسخ الاحتياطي واستعادة قاعدة بيانات الحسابات"
                >
                  <Database className="w-4 h-4 text-blue-400" />
                  <span>نسخ الحسابات</span>
                </button>
                <button
                  type="button"
                  onClick={loadOverview}
                  className="p-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer"
                  title="تحديث"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFormError(null);
                    setShowCreateModal(true);
                  }}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>إضافة عميل جديد</span>
                </button>
              </div>
            </div>

            {loading ? (
              <div className="p-10 text-center text-slate-400 text-sm">جاري تحميل قائمة العملاء...</div>
            ) : filteredStores.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <Users className="w-10 h-10 text-slate-600 mx-auto" />
                <div className="text-slate-300 font-medium">لا يوجد عملاء مطابقون للفلتر الحالي</div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
                    <tr>
                      <th className="py-3 px-4 font-semibold">المحل والعميل</th>
                      <th className="py-3 px-4 font-semibold">البريد والهاتف</th>
                      <th className="py-3 px-4 font-semibold">المنظومة</th>
                      <th className="py-3 px-4 font-semibold">حالة الحساب</th>
                      <th className="py-3 px-4 font-semibold">الترخيص والصلاحية</th>
                      <th className="py-3 px-4 font-semibold">آخر اتصال</th>
                      <th className="py-3 px-4 font-semibold">الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredStores.map((s) => {
                      const isOnline =
                        s.last_seen_at &&
                        Date.now() - new Date(s.last_seen_at + 'Z').getTime() < 1000 * 60 * 10;
                      const isPermanent = Boolean(s.is_permanent) || s.license_duration_type === 'permanent';
                      const msRemaining = new Date(s.license_expires_at).getTime() - Date.now();
                      const expired = !isPermanent && msRemaining < 0;
                      const daysRemaining = isPermanent
                        ? null
                        : Math.max(0, Math.ceil(msRemaining / 86_400_000));

                      return (
                        <tr key={s.id} className="hover:bg-slate-800/30">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-white">{s.name}</div>
                            <div className="text-xs text-slate-400">{s.owner_name}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="text-xs text-slate-200 font-mono-num" dir="ltr">
                              {s.email}
                            </div>
                            <div className="text-xs text-slate-400 font-mono-num" dir="ltr">
                              {s.phone || '—'}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <div className="flex flex-wrap gap-1 max-w-[220px]">
                              {(s.allowed_modules && s.allowed_modules.length > 0) ? (
                                s.allowed_modules.map((code) => (
                                  <span
                                    key={code}
                                    className={`px-2 py-0.5 rounded font-medium border ${
                                      code === s.system_type
                                        ? 'bg-blue-950/70 border-blue-700 text-blue-200'
                                        : 'bg-slate-800/80 border-slate-700 text-slate-300'
                                    }`}
                                  >
                                    {moduleNameByCode.get(code) || code}
                                  </span>
                                ))
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-800 text-amber-300 font-medium">
                                  بدون منظومة
                                </span>
                              )}
                            </div>
                            <div className="text-slate-500 font-mono-num mt-1">v{s.client_version || '1.0.0'}</div>
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <div className={s.status === 'active' ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                              {s.status === 'active' ? 'نشط' : 'موقوف'}
                            </div>
                            <div
                              className={
                                s.owner_user_status === 'pending_verification' || s.owner_user_status === 'pending_password'
                                  ? 'text-amber-400'
                                  : 'text-slate-500'
                              }
                            >
                              {s.owner_user_status === 'pending_verification' || s.owner_user_status === 'pending_password'
                                ? 'بانتظار التحقق وتفعيل الحساب'
                                : 'الحساب مفعّل'}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs font-mono-num space-y-0.5">
                            {isPermanent ? (
                              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-950/60 border border-blue-700 text-blue-300 font-bold">
                                <InfinityIcon className="w-3.5 h-3.5" />
                                <span>ترخيص دائم</span>
                              </div>
                            ) : (
                              <>
                                <div className={expired ? 'text-red-400 font-bold' : 'text-slate-200'}>
                                  {expired ? 'منتهي: ' : 'ينتهي: '}
                                  {typeof s.license_expires_at === 'string' && s.license_expires_at
                                    ? s.license_expires_at.slice(0, 10)
                                    : 'غير محدد'}
                                </div>
                                <div className={daysRemaining !== null && daysRemaining <= 15 ? 'text-amber-400' : 'text-slate-500'}>
                                  المتبقي: {daysRemaining ?? '—'} يوم
                                </div>
                              </>
                            )}
                            <div className="text-[11px] text-slate-500">
                              بدأ:{' '}
                              {typeof (s.license_started_at || s.created_at) === 'string' &&
                              (s.license_started_at || s.created_at)
                                ? String(s.license_started_at || s.created_at).slice(0, 10)
                                : '—'}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <span className={isOnline ? 'text-emerald-400 font-medium' : 'text-slate-400'}>
                              {isOnline
                                ? 'متصل الآن'
                                : typeof s.last_seen_at === 'string' && s.last_seen_at
                                  ? s.last_seen_at.replace('T', ' ').slice(0, 16)
                                  : 'لم يتصل بعد'}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => openModulesModal(s)}
                                className="px-2.5 py-1 rounded bg-blue-950/70 hover:bg-blue-900/70 border border-blue-800 text-xs text-blue-200 cursor-pointer flex items-center gap-1"
                                title="تحديد أو تعديل المنظومات المسموح بها لهذا المستخدم"
                              >
                                <Layers className="w-3 h-3" />
                                <span>تعديل المنظومات</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditLicense(s)}
                                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                              >
                                الترخيص والصلاحيات
                              </button>
                              <button
                                type="button"
                                onClick={() => openHistoryModal(s)}
                                className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                                title="سجل تغييرات وتجديدات الترخيص"
                              >
                                <History className="w-3.5 h-3.5" />
                              </button>
                              {(s.owner_user_status === 'pending_verification' ||
                                s.owner_user_status === 'pending_password') && (
                                <button
                                  type="button"
                                  disabled={resendingOtpStoreId === s.id}
                                  onClick={() => handleResendOtp(s.id, s.name)}
                                  className="p-1.5 rounded bg-blue-950/70 hover:bg-blue-900/70 text-blue-300 border border-blue-800 cursor-pointer disabled:opacity-50"
                                  title="إعادة إرسال رمز التحقق (OTP) إلى بريد صاحب المحل"
                                >
                                  <Mail className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(s)}
                                className={`p-1.5 rounded cursor-pointer ${
                                  s.status === 'active'
                                    ? 'bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-800'
                                    : 'bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 border border-emerald-800'
                                }`}
                                title={s.status === 'active' ? 'إيقاف الحساب' : 'تفعيل الحساب'}
                              >
                                <Power className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* System Modules Registry */}
            <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-white font-semibold">
                <Layers className="w-5 h-5 text-blue-400" />
                <h2>الأنظمة التجارية المسجلة</h2>
              </div>
              <div className="divide-y divide-slate-800">
                {modules.map((m) => (
                  <div key={m.code} className="py-3 flex items-start justify-between gap-4">
                    <div>
                      <div className="font-medium text-white text-sm">{m.name_ar}</div>
                      <div className="text-xs text-slate-400 mt-0.5">{m.description_ar}</div>
                      <div className="text-xs text-slate-500 mt-1 font-mono-num">
                        {m.code} · الإصدار {m.version}
                      </div>
                    </div>
                    <span className={`text-xs font-medium shrink-0 ${m.is_active ? 'text-emerald-400' : 'text-slate-400'}`}>
                      {m.is_active ? 'مكتمل ومفعل' : 'مرحلة قادمة'}
                    </span>
                  </div>
                ))}
              </div>

              <form onSubmit={handleCreateModule} className="pt-4 border-t border-slate-800 space-y-3">
                <h3 className="text-sm font-semibold text-slate-200">تسجيل منظومة نشاط تجاري جديدة مستقبلاً</h3>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    placeholder="الرمز (مثال: clinic)"
                    dir="ltr"
                    value={newModuleForm.code}
                    onChange={(e) => setNewModuleForm({ ...newModuleForm, code: e.target.value })}
                    className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white text-left focus:border-blue-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    required
                    placeholder="الاسم بالعربية"
                    value={newModuleForm.nameAr}
                    onChange={(e) => setNewModuleForm({ ...newModuleForm, nameAr: e.target.value })}
                    className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <input
                  type="text"
                  placeholder="وصف النشاط والمميزات"
                  value={newModuleForm.descriptionAr}
                  onChange={(e) => setNewModuleForm({ ...newModuleForm, descriptionAr: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                >
                  حفظ تعريف المنظومة
                </button>
              </form>
            </section>

            {/* Version Updates & Releases */}
            <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
              <h2 className="font-semibold text-white">إدارة تحديثات النسخ (Releases)</h2>
              <form onSubmit={handlePublishRelease} className="space-y-3 bg-[#0B1120] p-4 rounded-xl border border-slate-800">
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={releaseForm.moduleCode}
                    onChange={(e) => setReleaseForm({ ...releaseForm, moduleCode: e.target.value })}
                    className="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-sm text-white"
                  >
                    {modules.map((m) => (
                      <option key={m.code} value={m.code}>
                        {m.name_ar}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    dir="ltr"
                    placeholder="1.0.1"
                    value={releaseForm.version}
                    onChange={(e) => setReleaseForm({ ...releaseForm, version: e.target.value })}
                    className="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-sm text-white text-left font-mono-num"
                  />
                </div>
                <textarea
                  rows={2}
                  required
                  placeholder="ملاحظات التحديث..."
                  value={releaseForm.releaseNotes}
                  onChange={(e) => setReleaseForm({ ...releaseForm, releaseNotes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-sm text-white"
                />
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={releaseForm.isMandatory}
                      onChange={(e) => setReleaseForm({ ...releaseForm, isMandatory: e.target.checked })}
                      className="accent-blue-500"
                    />
                    <span>تحديث إلزامي للنسخ المتصلة</span>
                  </label>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    إصدار تحديث جديد
                  </button>
                </div>
              </form>

              <div className="space-y-2 max-h-80 overflow-y-auto scroll-clean">
                {releases.map((r) => (
                  <div key={r.id} className="p-3 rounded-lg bg-[#0B1120] border border-slate-800 text-xs">
                    <div className="flex items-center justify-between text-slate-200 font-semibold">
                      <span>
                        {r.module_name_ar} · v{r.version}
                      </span>
                      <span className={r.is_mandatory ? 'text-amber-400' : 'text-slate-400'}>
                        {r.is_mandatory ? 'إلزامي' : 'اختياري'}
                      </span>
                    </div>
                    <p className="text-slate-400 mt-1">{r.release_notes}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
        </div>
      </main>

      {/* Create Customer Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-[#111827] border border-slate-800 rounded-2xl p-6 max-h-[90vh] overflow-y-auto scroll-clean">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-white">إضافة عميل جديد وتخصيص منظومة</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomer} className="space-y-4">
              {formError && (
                <div className="p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs">
                  {formError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">اسم المحل / الصيدلية</label>
                  <input
                    type="text"
                    required
                    value={form.storeName}
                    onChange={(e) => setForm({ ...form, storeName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">اسم العميل</label>
                  <input
                    type="text"
                    required
                    value={form.ownerName}
                    onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">البريد الإلكتروني لصاحب المحل</label>
                  <input
                    type="email"
                    required
                    dir="ltr"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="owner@example.com"
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">رقم الهاتف</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white text-left font-mono-num"
                  />
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#0B1120] border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-200">
                    المنظومات المسموح بها لهذا المستخدم (اختر منظومة واحدة أو أكثر)
                  </label>
                  <span className="text-[11px] font-mono-num text-blue-300">
                    المحدد: {form.allowedModules.length}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {modules.map((m) => {
                    const isDisabled = !m.is_active;
                    const checked = form.allowedModules.includes(m.code);
                    return (
                      <label
                        key={m.code}
                        className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-xs transition-colors ${
                          isDisabled
                            ? 'bg-slate-900/40 border-slate-800/70 text-slate-500 cursor-not-allowed'
                            : checked
                            ? 'bg-blue-950/60 border-blue-600 text-white cursor-pointer'
                            : 'bg-[#111827] border-slate-700/80 text-slate-300 hover:border-slate-500 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            disabled={isDisabled}
                            checked={checked}
                            onChange={() => toggleCreateModule(m.code)}
                            className="accent-blue-500 shrink-0"
                          />
                          <span className="truncate font-medium">{m.name_ar}</span>
                        </div>
                        {isDisabled && (
                          <span className="text-[10px] text-amber-400/90 shrink-0">قريباً</span>
                        )}
                      </label>
                    );
                  })}
                </div>
                {form.allowedModules.length === 0 && (
                  <div className="text-[11px] text-red-400">
                    يجب تحديد منظومة واحدة على الأقل للمستخدم قبل الحفظ.
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {form.allowedModules.length > 1 && (
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">المنظومة الافتراضية عند الدخول</label>
                      <select
                        value={form.allowedModules.includes(form.systemType) ? form.systemType : form.allowedModules[0]}
                        onChange={(e) => setForm({ ...form, systemType: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white"
                      >
                        {form.allowedModules.map((code) => (
                          <option key={code} value={code}>
                            {moduleNameByCode.get(code) || code}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">سماح أوفلاين (ساعات)</label>
                    <input
                      type="number"
                      min={1}
                      value={form.offlineGraceHours}
                      onChange={(e) => setForm({ ...form, offlineGraceHours: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-sm text-white font-mono-num"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-3">
                <div className="text-xs font-bold text-slate-200">مدة ونوع الترخيص</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'months', label: 'بالأشهر' },
                      { id: 'years', label: 'بالسنوات' },
                      { id: 'permanent', label: 'دائم (مدى الحياة)' },
                      { id: 'custom', label: 'تاريخ مخصص' },
                    ] as const
                  ).map((dt) => (
                    <button
                      key={dt.id}
                      type="button"
                      onClick={() => setForm({ ...form, licenseDurationType: dt.id })}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold cursor-pointer border ${
                        form.licenseDurationType === dt.id
                          ? 'bg-blue-600 text-white border-blue-500'
                          : 'bg-[#111827] border-slate-700 text-slate-300'
                      }`}
                    >
                      {dt.label}
                    </button>
                  ))}
                </div>

                {form.licenseDurationType === 'months' && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {[1, 2, 3, 6, 12, 24].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setForm({ ...form, licenseDurationValue: m })}
                        className={`px-2.5 py-1 rounded text-xs font-mono-num cursor-pointer ${
                          form.licenseDurationValue === m ? 'bg-blue-600 text-white font-bold' : 'bg-[#111827] text-slate-300 border border-slate-700'
                        }`}
                      >
                        {m} شهر
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      value={form.licenseDurationValue}
                      onChange={(e) => setForm({ ...form, licenseDurationValue: Math.max(1, Number(e.target.value)) })}
                      className="w-20 px-2 py-1 rounded bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                    />
                  </div>
                )}

                {form.licenseDurationType === 'years' && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {[1, 2, 3, 5].map((y) => (
                      <button
                        key={y}
                        type="button"
                        onClick={() => setForm({ ...form, licenseDurationValue: y })}
                        className={`px-2.5 py-1 rounded text-xs font-mono-num cursor-pointer ${
                          form.licenseDurationValue === y ? 'bg-blue-600 text-white font-bold' : 'bg-[#111827] text-slate-300 border border-slate-700'
                        }`}
                      >
                        {y} سنة
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      value={form.licenseDurationValue}
                      onChange={(e) => setForm({ ...form, licenseDurationValue: Math.max(1, Number(e.target.value)) })}
                      className="w-20 px-2 py-1 rounded bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                    />
                  </div>
                )}

                {form.licenseDurationType === 'custom' && (
                  <input
                    type="date"
                    value={form.customExpiresAt}
                    onChange={(e) => setForm({ ...form, customExpiresAt: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-sm text-white font-mono-num"
                  />
                )}

                {form.licenseDurationType === 'permanent' && (
                  <div className="text-xs text-blue-300">
                    سيُمنح العميل ترخيصاً دائماً غير مقيد بتاريخ انتهاء.
                  </div>
                )}
              </div>

              <div>
                <div className="text-xs text-slate-300 mb-2">صلاحيات العميل في المنظومة</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {Object.entries(PERMISSION_LABELS).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 text-xs text-slate-300 bg-[#0B1120] p-2 rounded-lg border border-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(form.permissions[key as keyof typeof DEFAULT_PERMISSIONS])}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            permissions: { ...form.permissions, [key]: e.target.checked },
                          })
                        }
                        className="accent-blue-500"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-sm cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={submitting || form.allowedModules.length === 0}
                  className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'جاري الإنشاء وإرسال رمز التحقق...' : 'إنشاء المحل وإرسال رمز التحقق'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* OTP Delivery Status Modal */}
      {otpModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {otpModal.sent || otpModal.preRegisteredOnly ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0" />
                )}
                <h3 className="text-lg font-bold text-white">
                  {otpModal.preRegisteredOnly
                    ? 'تم تسجيل المحل والبريد مسبقاً بنجاح'
                    : otpModal.sent
                    ? 'تم إرسال رمز التحقق بنجاح'
                    : 'تعذر إرسال رمز التحقق'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOtpModal(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">المحل:</span>
                <span className="text-white font-semibold">{otpModal.storeName}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">البريد المسجل:</span>
                <span dir="ltr" className="text-blue-400 font-mono-num">
                  {otpModal.emailMasked}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">حالة الحساب:</span>
                <span className="text-amber-400 font-medium">انتظار التحقق وتعيين كلمة المرور</span>
              </div>
              {!otpModal.preRegisteredOnly && otpModal.expiryMinutes ? (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">صلاحية الرمز:</span>
                  <span className="text-slate-200 font-mono-num">{otpModal.expiryMinutes} دقائق</span>
                </div>
              ) : null}
              {otpModal.provider && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">مزود البريد:</span>
                  <span className="text-slate-200 uppercase font-mono-num">{otpModal.provider}</span>
                </div>
              )}
            </div>

            {otpModal.preRegisteredOnly ? (
              <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-800 text-emerald-300 text-xs leading-relaxed">
                تم حفظ المحل وتحديد المنظومات المصرح بها في قاعدة البيانات دون إرسال أي رسالة بريد إلكتروني تلقائياً. سيصل رمز التحقق (OTP) فقط عندما يفتح صاحب المحل التطبيق ويضغط «إنشاء حساب» ثم يكتب بريده ويضغط «إرسال رمز التحقق».
              </div>
            ) : otpModal.sent ? (
              <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-800 text-emerald-300 text-xs leading-relaxed">
                تم إرسال رمز التحقق المكوّن من 6 أرقام مباشرة إلى بريد صاحب المحل. سيُطلب منه إدخال الرمز ثم إنشاء كلمة المرور لتفعيل الحساب. لا يتم عرض رمز التحقق أو كلمات المرور هنا لحماية الأمان.
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-amber-950/50 border border-amber-800 text-amber-200 text-xs leading-relaxed">
                {otpModal.error || 'تعذر إرسال رسالة التحقق حالياً.'}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-2">
              {!otpModal.preRegisteredOnly && (
                <button
                  type="button"
                  disabled={otpModal.resendCooldown > 0 || resendingOtpStoreId === otpModal.storeId}
                  onClick={() => handleResendOtp(otpModal.storeId, otpModal.storeName)}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${resendingOtpStoreId === otpModal.storeId ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {otpModal.resendCooldown > 0
                      ? `إعادة الإرسال بعد ${otpModal.resendCooldown} ث`
                      : 'إعادة إرسال رمز التحقق'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOtpModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-sm cursor-pointer mr-auto"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit License & Permissions Modal */}
      {editingStore && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto scroll-clean">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">تجديد وتعديل الترخيص: {editingStore.name}</h3>
              <button type="button" onClick={() => setEditingStore(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveLicenseEdit} className="space-y-4">
              <div className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-3">
                <div className="text-xs font-bold text-slate-200">نوع ومدة التجديد</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'months', label: 'أشهر' },
                      { id: 'years', label: 'سنوات' },
                      { id: 'permanent', label: 'ترخيص دائم' },
                      { id: 'custom', label: 'تاريخ محدد' },
                    ] as const
                  ).map((dt) => (
                    <button
                      key={dt.id}
                      type="button"
                      onClick={() => setEditDurationType(dt.id)}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold cursor-pointer border ${
                        editDurationType === dt.id
                          ? 'bg-blue-600 text-white border-blue-500'
                          : 'bg-[#111827] border-slate-700 text-slate-300'
                      }`}
                    >
                      {dt.label}
                    </button>
                  ))}
                </div>

                {(editDurationType === 'months' || editDurationType === 'years') && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {(editDurationType === 'months' ? [1, 3, 6, 12, 24] : [1, 2, 3, 5]).map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setEditDurationValue(val)}
                          className={`px-2.5 py-1 rounded text-xs font-mono-num cursor-pointer ${
                            editDurationValue === val ? 'bg-blue-600 text-white font-bold' : 'bg-[#111827] text-slate-300 border border-slate-700'
                          }`}
                        >
                          {val} {editDurationType === 'months' ? 'شهر' : 'سنة'}
                        </button>
                      ))}
                      <input
                        type="number"
                        min={1}
                        value={editDurationValue}
                        onChange={(e) => setEditDurationValue(Math.max(1, Number(e.target.value)))}
                        className="w-20 px-2 py-1 rounded bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editRenewFromCurrent}
                        onChange={(e) => setEditRenewFromCurrent(e.target.checked)}
                        className="accent-blue-500"
                      />
                      <span>إضافة المدة إلى تاريخ الانتهاء الحالي إذا كان الترخيص لا يزال سارياً</span>
                    </label>
                  </div>
                )}

                {editDurationType === 'custom' && (
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">تاريخ انتهاء الترخيص</label>
                    <input
                      type="date"
                      required
                      value={editLicenseDate}
                      onChange={(e) => setEditLicenseDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-sm text-white font-mono-num"
                    />
                  </div>
                )}

                {editDurationType === 'permanent' && (
                  <div className="text-xs text-blue-300">
                    سيتم ترقية العميل إلى ترخيص دائم مدى الحياة مع الحفاظ على جميع بياناته.
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">سماح أوفلاين (ساعات)</label>
                  <input
                    type="number"
                    min={1}
                    value={editGraceHours}
                    onChange={(e) => setEditGraceHours(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">نوع المنظومة</label>
                  <select
                    value={editSystemType}
                    onChange={(e) => setEditSystemType(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white"
                  >
                    {modules.map((m) => (
                      <option key={m.code} value={m.code} disabled={!m.is_active}>
                        {m.name_ar} {!m.is_active ? '(قريباً)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-300 mb-1">ملاحظات سجل الترخيص (اختياري)</label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="مثال: تجديد سنوي مدفوع"
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {Object.entries(PERMISSION_LABELS).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-xs text-slate-300 bg-[#0B1120] p-2 rounded-lg border border-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(editPermissions[key])}
                      onChange={(e) =>
                        setEditPermissions({ ...editPermissions, [key]: e.target.checked })
                      }
                      className="accent-blue-500"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingStore(null)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-sm cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingLicense}
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
                >
                  {savingLicense ? 'جاري الحفظ...' : 'حفظ التعديلات وتوثيق التجديد'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* License History Modal */}
      {historyStore && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-white">سجل التراخيص: {historyStore.name}</h3>
                <p className="text-xs text-slate-400">{historyStore.owner_name} — {historyStore.email}</p>
              </div>
              <button type="button" onClick={() => setHistoryStore(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto scroll-clean space-y-2">
              {loadingHistory ? (
                <div className="py-8 text-center text-sm text-slate-400">جاري تحميل السجل...</div>
              ) : historyItems.length === 0 ? (
                <div className="py-8 text-center text-sm text-slate-500">لا توجد قيود مسجلة بعد.</div>
              ) : (
                historyItems.map((h) => (
                  <div key={h.id} className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 flex items-center justify-between gap-4 text-xs">
                    <div className="space-y-1">
                      <div className="font-bold text-blue-300">
                        {h.action === 'initial' ? 'إصدار ترخيص أولي' : 'تجديد / تعديل الترخيص'}
                        {h.is_permanent ? ' · دائم (مدى الحياة)' : ` · (${h.duration_value} ${h.duration_type})`}
                      </div>
                      {h.notes && <div className="text-slate-300">{h.notes}</div>}
                      <div className="text-slate-500 font-mono-num">
                        تاريخ العملية: {new Date(h.created_at).toLocaleString('ar-LY')}
                      </div>
                    </div>
                    <div className="text-left font-mono-num shrink-0 space-y-0.5">
                      <div className="text-slate-300">
                        بدأ: {typeof h.started_at === 'string' && h.started_at ? h.started_at.slice(0, 10) : '—'}
                      </div>
                      <div className="text-emerald-400">
                        {h.is_permanent
                          ? 'بدون تاريخ انتهاء'
                          : `ينتهي: ${typeof h.expires_at === 'string' && h.expires_at ? h.expires_at.slice(0, 10) : 'غير محدد'}`}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {/* Edit User Allowed Modules Modal */}
      {modulesModalStore && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto scroll-clean">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-white">تعديل المنظومات المسموح بها</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {modulesModalStore.name} — {modulesModalStore.owner_name} ({modulesModalStore.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModulesModalStore(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUserModules} className="space-y-4">
              {modulesModalError && (
                <div className="p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs">
                  {modulesModalError}
                </div>
              )}

              <div className="text-xs text-slate-300 leading-relaxed">
                حدد المنظومات التي يحق لهذا المستخدم الدخول إليها. تُطبَّق التعديلات فوراً على الحساب وعلى واجهات الخادم.
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {modules.map((m) => {
                  const isDisabled = !m.is_active;
                  const checked = selectedEditModules.includes(m.code);
                  return (
                    <label
                      key={m.code}
                      className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-xs transition-colors ${
                        isDisabled
                          ? 'bg-slate-900/40 border-slate-800/70 text-slate-500 cursor-not-allowed'
                          : checked
                          ? 'bg-blue-950/60 border-blue-600 text-white cursor-pointer'
                          : 'bg-[#0B1120] border-slate-700/80 text-slate-300 hover:border-slate-500 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          disabled={isDisabled}
                          checked={checked}
                          onChange={() => toggleEditModule(m.code)}
                          className="accent-blue-500 shrink-0"
                        />
                        <span className="truncate font-medium">{m.name_ar}</span>
                      </div>
                      {isDisabled && (
                        <span className="text-[10px] text-amber-400/90 shrink-0">قريباً</span>
                      )}
                    </label>
                  );
                })}
              </div>

              {selectedEditModules.length === 0 && (
                <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-800/70 text-amber-200 text-xs">
                  لا يمكن إزالة جميع المنظومات. يجب الإبقاء على منظومة واحدة على الأقل.
                </div>
              )}

              {selectedEditModules.length > 1 && (
                <div>
                  <label className="block text-xs text-slate-300 mb-1">المنظومة الافتراضية عند تسجيل الدخول</label>
                  <select
                    value={selectedEditModules.includes(selectedDefaultModule) ? selectedDefaultModule : selectedEditModules[0]}
                    onChange={(e) => setSelectedDefaultModule(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white"
                  >
                    {selectedEditModules.map((code) => (
                      <option key={code} value={code}>
                        {moduleNameByCode.get(code) || code}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModulesModalStore(null)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-sm cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingModules || selectedEditModules.length === 0}
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingModules ? 'جاري الحفظ...' : 'حفظ وتطبيق فوراً'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accounts Database Backup & Restore Modal */}
      {showAccountsBackupModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#111827] border border-slate-800 rounded-2xl p-6 max-h-[90vh] overflow-y-auto scroll-clean space-y-4">
            <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 text-blue-400" />
                <h3 className="text-base font-bold text-white">النسخ الاحتياطي واستعادة قاعدة بيانات الحسابات</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAccountsBackupModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              يحفظ النظام تلقائياً نسخة احتياطية من جميع الحسابات (الأونر، أصحاب المحلات، الموظفين، كلمات المرور المشفرة، والصلاحيات) عند التشغيل وكل 10 دقائق. يمكنك أيضاً تنزيل نسخة على جهازك أو استعادة أي نسخة سابقة بأمان دون حذف البيانات الحالية.
            </p>

            {backupMsg && (
              <div className="p-3 rounded-lg bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{backupMsg}</span>
              </div>
            )}
            {backupError && (
              <div className="p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{backupError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={backupBusy}
                onClick={handleExportAccountsBackup}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                <span>تنزيل نسخة احتياطية (JSON)</span>
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={handleCreateAccountsSnapshot}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Database className="w-4 h-4" />
                <span>حفظ لقطة فورية على الخادم</span>
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => restoreFileRef.current?.click()}
                className="flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>استعادة من ملف JSON</span>
              </button>
              <input
                ref={restoreFileRef}
                type="file"
                accept="application/json,.json"
                onChange={handleRestoreFromFile}
                className="hidden"
              />
            </div>

            <div className="border-t border-slate-800 pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-200">النسخ المحفوظة تلقائياً ويدوياً على الخادم</h4>
                <button
                  type="button"
                  disabled={loadingSnapshots}
                  onClick={loadBackupSnapshots}
                  className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingSnapshots ? 'animate-spin' : ''}`} />
                  <span>تحديث القائمة</span>
                </button>
              </div>

              {loadingSnapshots ? (
                <div className="text-xs text-slate-400 py-4 text-center">جاري قراءة النسخ الاحتياطية...</div>
              ) : backupSnapshots.length === 0 ? (
                <div className="text-xs text-slate-500 py-4 text-center border border-dashed border-slate-800 rounded-lg">
                  لا توجد لقطات محفوظة بعد. اضغط «حفظ لقطة فورية على الخادم».
                </div>
              ) : (
                <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl overflow-hidden max-h-60 overflow-y-auto scroll-clean">
                  {backupSnapshots.map((snap) => (
                    <div
                      key={snap.filename}
                      className="p-3 flex items-center justify-between gap-3 bg-[#0B1120] hover:bg-slate-900/80 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-200 font-mono-num truncate" dir="ltr">
                          {snap.filename}
                        </div>
                        <div className="text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                          <span>{snap.usersCount} مستخدم</span>
                          <span>·</span>
                          <span>{snap.storesCount} منشأة</span>
                          <span>·</span>
                          <span className="font-mono-num">{(snap.sizeBytes / 1024).toFixed(1)} KB</span>
                          <span>·</span>
                          <span>
                            {snap.reason === 'startup'
                              ? 'بدء التشغيل'
                              : snap.reason === 'periodic'
                              ? 'تلقائي'
                              : 'يدوي'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={backupBusy}
                        onClick={() => handleRestoreSnapshot(snap.filename)}
                        className="px-3 py-1.5 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-800 text-amber-200 text-xs font-medium cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        استعادة
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
