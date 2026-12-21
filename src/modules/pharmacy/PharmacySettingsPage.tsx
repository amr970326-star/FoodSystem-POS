import React, { useEffect, useState } from 'react';
import { Download, Keyboard, Plus, Printer, Save, Shield, Upload, UserPlus, X } from 'lucide-react';
import { apiRequest } from '../../core/api';
import { BarcodeStudioSection } from '../../core/BarcodeStudioSection';
import { CashierVisualSettingsSection } from '../../core/CashierVisualSettingsSection';
import { SharedAdvancedSettingsSection } from '../../core/SharedAdvancedSettingsSection';
import type {
  AuthUser,
  DesktopPrinterInfo,
  PharmacyDrug,
  Sale,
  StoreSettings,
  StoreSubUser,
} from '../../core/types';
import { ReceiptModal } from '../food/ReceiptModal';
import { buildThermalReceiptHtml } from '../food/thermalReceipt';

interface PharmacySettingsPageProps {
  user: AuthUser;
  settings: StoreSettings | null;
  drugs: PharmacyDrug[];
  onRefreshAll: () => Promise<void>;
}

const PHARMACY_PERMISSION_KEYS: Array<{ key: string; label: string }> = [
  { key: 'pos', label: 'الكاشير' },
  { key: 'returns', label: 'المرتجعات السريعة' },
  { key: 'cancelSale', label: 'إلغاء فاتورة' },
  { key: 'products', label: 'الأدوية والتشغيلات' },
  { key: 'purchases', label: 'المشتريات' },
  { key: 'inventory', label: 'الجرد والحركة' },
  { key: 'suppliers', label: 'الموردون' },
  { key: 'expenses', label: 'المصروفات' },
  { key: 'reports', label: 'التقارير والأرباح' },
  { key: 'barcodes', label: 'توليد وطباعة الباركود' },
  { key: 'notifications', label: 'مركز الإشعارات' },
  { key: 'settings', label: 'الإعدادات' },
];

export const PharmacySettingsPage: React.FC<PharmacySettingsPageProps> = ({
  user,
  settings,
  drugs,
  onRefreshAll,
}) => {
  const [form, setForm] = useState({
    shop_name: settings?.shop_name || '',
    logo_data_url: settings?.logo_data_url || '',
    phone: settings?.phone || '',
    address: settings?.address || '',
    currency: settings?.currency || 'د.ل',
    printer_name: settings?.printer_name || 'الطابعة الافتراضية',
    receipt_size: settings?.receipt_size || '80mm',
    barcode_prefix: settings?.barcode_prefix || '',
    auto_print_enabled: Boolean(settings?.auto_print_enabled ?? 1),
    auto_backup_enabled: Boolean(settings?.auto_backup_enabled ?? 1),
    backup_interval_hours: settings?.backup_interval_hours || 24,
  });

  const [printers, setPrinters] = useState<DesktopPrinterInfo[]>([]);
  const [customPrinterMode, setCustomPrinterMode] = useState(false);
  const [testingPrint, setTestingPrint] = useState(false);
  const [testReceiptPreview, setTestReceiptPreview] = useState<Sale | null>(null);

  const [subUsers, setSubUsers] = useState<StoreSubUser[]>([]);
  const [newStaff, setNewStaff] = useState<Record<string, unknown>>({
    name: '',
    email: '',
    phone: '',
    password: '',
    pos: true,
    returns: true,
    cancelSale: false,
    products: true,
    purchases: false,
    inventory: true,
    suppliers: false,
    expenses: false,
    reports: false,
    barcodes: true,
    notifications: true,
    settings: false,
  });

  const [editingPermUser, setEditingPermUser] = useState<StoreSubUser | null>(null);
  const [editingPermsMap, setEditingPermsMap] = useState<Record<string, boolean>>({});
  const [savingPerms, setSavingPerms] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSettingsData = async () => {
    try {
      const res = await apiRequest<{ settings: StoreSettings; users: StoreSubUser[] }>(
        '/api/pharmacy/settings'
      );
      setSubUsers(res.users);
      if (res.settings) {
        setForm({
          shop_name: res.settings.shop_name,
          logo_data_url: res.settings.logo_data_url,
          phone: res.settings.phone,
          address: res.settings.address,
          currency: res.settings.currency,
          printer_name: res.settings.printer_name || 'الطابعة الافتراضية',
          receipt_size: res.settings.receipt_size || '80mm',
          barcode_prefix: res.settings.barcode_prefix || '',
          auto_print_enabled: res.settings.auto_print_enabled !== 0,
          auto_backup_enabled: Boolean(res.settings.auto_backup_enabled),
          backup_interval_hours: res.settings.backup_interval_hours,
        });
      }
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    loadSettingsData();
    if (window.desktopRuntime?.listPrinters) {
      window.desktopRuntime
        .listPrinters()
        .then((list) => {
          if (Array.isArray(list)) {
            setPrinters(list);
          }
        })
        .catch(() => {});
    }
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/pharmacy/settings', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      setNotice('تم حفظ إعدادات الصيدلية والطباعة بنجاح.');
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.');
    }
  };

  const buildPreviewSettings = (): StoreSettings => ({
    store_id: settings?.store_id || 1,
    shop_name: form.shop_name || 'Pharmacy System',
    logo_data_url: form.logo_data_url,
    phone: form.phone,
    address: form.address,
    currency: form.currency || 'د.ل',
    printer_name: form.printer_name || 'الطابعة الافتراضية',
    receipt_size: form.receipt_size || '80mm',
    barcode_prefix: form.barcode_prefix,
    auto_print_enabled: form.auto_print_enabled ? 1 : 0,
    auto_barcode_enabled: settings?.auto_barcode_enabled ?? 1,
    auto_backup_enabled: form.auto_backup_enabled ? 1 : 0,
    backup_interval_hours: form.backup_interval_hours || 24,
  });

  const handleTestPrinter = async () => {
    setNotice(null);
    setError(null);
    setTestingPrint(true);

    const sampleSale: Sale = {
      id: 0,
      invoice_number: 'PH-TEST-0001',
      client_tx_id: 'pharmacy-test-print',
      cashier_name: user.name,
      items_count: 1,
      total_amount: 12,
      total_cost: 0,
      gross_profit: 0,
      payment_method: 'نقدي',
      status: 'completed',
      created_at: new Date().toISOString(),
      items: [
        {
          product_id: 0,
          product_name: 'اختبار طباعة فاتورة الصيدلية',
          quantity: 1,
          unit_price: 12,
          unit_cost: 0,
          line_total: 12,
        },
      ],
    };

    const previewSettings = buildPreviewSettings();

    try {
      if (window.desktopRuntime?.printSilentReceipt) {
        const receiptHtml = buildThermalReceiptHtml(sampleSale, previewSettings);
        const result = await window.desktopRuntime.printSilentReceipt({
          printerName: previewSettings.printer_name,
          receiptSize: previewSettings.receipt_size,
          receiptHtml,
        });
        if (result.ok) {
          setNotice(
            `تم إرسال إيصال الاختبار بنجاح إلى (${previewSettings.printer_name}) بمقاس ${previewSettings.receipt_size}.`
          );
        } else {
          setError(
            `تعذر الطباعة على الطابعة (${previewSettings.printer_name}): ${result.error || 'الطابعة غير متصلة أو غير جاهزة.'}`
          );
          await apiRequest('/api/pharmacy/notifications/event', {
            method: 'POST',
            body: JSON.stringify({
              category: 'print_failed',
              title: 'فشل اختبار الطابعة الحرارية',
              message: result.error || `تعذر الطباعة على ${previewSettings.printer_name}`,
              severity: 'danger',
              targetTab: 'settings',
            }),
          }).catch(() => {});
          setTestReceiptPreview(sampleSale);
        }
      } else {
        setTestReceiptPreview(sampleSale);
        setNotice(
          'تم تجهيز إيصال الاختبار. في متصفح الويب استخدم زر «طباعة الإيصال» بالمعاينة، وفي نسخة Electron يتم الإرسال مباشرة للطابعة.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء اختبار الطابعة.');
    } finally {
      setTestingPrint(false);
    }
  };

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const permissionsPayload: Record<string, boolean> = {};
      for (const p of PHARMACY_PERMISSION_KEYS) {
        permissionsPayload[p.key] = Boolean(newStaff[p.key]);
      }
      await apiRequest('/api/pharmacy/users', {
        method: 'POST',
        body: JSON.stringify({
          name: String(newStaff.name || ''),
          email: String(newStaff.email || ''),
          phone: String(newStaff.phone || ''),
          password: String(newStaff.password || ''),
          permissions: permissionsPayload,
        }),
      });
      setNewStaff({
        name: '',
        email: '',
        phone: '',
        password: '',
        pos: true,
        returns: true,
        cancelSale: false,
        products: true,
        purchases: false,
        inventory: true,
        suppliers: false,
        expenses: false,
        reports: false,
        barcodes: true,
        notifications: true,
        settings: false,
      });
      setNotice('تم إضافة حساب الصيدلي / الموظف بنجاح.');
      await loadSettingsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة المستخدم.');
    }
  };

  const openEditPermissions = (u: StoreSubUser) => {
    let parsed: Record<string, boolean> = {};
    try {
      parsed = JSON.parse(u.permissions_json || '{}');
    } catch {
      parsed = {};
    }
    const normalized: Record<string, boolean> = {};
    for (const p of PHARMACY_PERMISSION_KEYS) {
      if (p.key === 'pos' || p.key === 'returns' || p.key === 'barcodes' || p.key === 'notifications') {
        normalized[p.key] = parsed[p.key] !== false;
      } else {
        normalized[p.key] = Boolean(parsed[p.key]);
      }
    }
    setEditingPermUser(u);
    setEditingPermsMap(normalized);
  };

  const handleSavePermissions = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPermUser) return;
    setSavingPerms(true);
    setError(null);
    try {
      await apiRequest(`/api/pharmacy/users/${editingPermUser.id}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ permissions: editingPermsMap }),
      });
      setEditingPermUser(null);
      setNotice(`تم تحديث صلاحيات "${editingPermUser.name}" بنجاح.`);
      await loadSettingsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث الصلاحيات.');
    } finally {
      setSavingPerms(false);
    }
  };

  const handleToggleSubUser = async (u: StoreSubUser) => {
    const next = u.status === 'active' ? 'suspended' : 'active';
    await apiRequest(`/api/pharmacy/users/${u.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    await loadSettingsData();
  };

  const handleDownloadBackup = async () => {
    setError(null);
    try {
      const data = await apiRequest<Record<string, unknown>>('/api/pharmacy/backup/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pharmacy-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('تم تصدير النسخة الاحتياطية للصيدلية بنجاح.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية.';
      setError(msg);
      await apiRequest('/api/pharmacy/notifications/event', {
        method: 'POST',
        body: JSON.stringify({
          category: 'backup_failed',
          title: 'فشل تصدير النسخة الاحتياطية',
          message: msg,
          severity: 'danger',
          targetTab: 'settings',
        }),
      }).catch(() => {});
    }
  };

  const handleRestoreBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await apiRequest('/api/pharmacy/backup/restore', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      setNotice('تمت استعادة بيانات الصيدلية بنجاح.');
      await onRefreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل استعادة النسخة الاحتياطية.';
      setError(msg);
      await apiRequest('/api/pharmacy/notifications/event', {
        method: 'POST',
        body: JSON.stringify({
          category: 'backup_failed',
          title: 'فشل استعادة النسخة الاحتياطية',
          message: msg,
          severity: 'danger',
          targetTab: 'settings',
        }),
      }).catch(() => {});
    }
  };

  const printerNames = Array.from(
    new Set(['الطابعة الافتراضية', ...printers.map((p) => p.name), ...(form.printer_name ? [form.printer_name] : [])])
  );

  return (
    <div className="space-y-6">
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-sm">
          {notice}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-5">
          <h2 className="font-bold text-white text-base">إعدادات الصيدلية والطباعة</h2>
          <form onSubmit={handleSaveSettings} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">اسم الصيدلية</label>
                <input
                  type="text"
                  required
                  value={form.shop_name}
                  onChange={(e) => setForm({ ...form, shop_name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">رقم الهاتف</label>
                <input
                  type="text"
                  dir="ltr"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white text-left font-mono-num outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">العنوان</label>
                <input
                  type="text"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">العملة</label>
                <input
                  type="text"
                  value={form.currency}
                  onChange={(e) => setForm({ ...form, currency: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">بادئة الباركود (اختياري)</label>
                <input
                  type="text"
                  dir="ltr"
                  value={form.barcode_prefix}
                  onChange={(e) => setForm({ ...form, barcode_prefix: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white text-left font-mono-num outline-none"
                />
              </div>
            </div>

            {/* Printing Settings Subsection */}
            <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <Printer className="w-4 h-4 text-emerald-400" />
                  <h3 className="font-bold text-white text-sm">إعدادات الطباعة</h3>
                </div>
                <button
                  type="button"
                  onClick={handleTestPrinter}
                  disabled={testingPrint}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111827] border border-slate-700 hover:border-blue-500 text-blue-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5 text-blue-400" />
                  <span>{testingPrint ? 'جاري الاختبار...' : 'اختبار الطابعة'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-white">تفعيل الطباعة التلقائية بعد إتمام البيع</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    عند التعطيل يتم حفظ الفاتورة وتصفير الكاشير دون محاولة طباعة تلقائية، مع إمكانية إعادة الطباعة من سجل الفواتير.
                  </div>
                </div>
                <div className="inline-flex rounded-lg border border-slate-700 bg-[#111827] p-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, auto_print_enabled: true }))}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                      form.auto_print_enabled
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    مفعّلة
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, auto_print_enabled: false }))}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                      !form.auto_print_enabled
                        ? 'bg-slate-700 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    غير مفعّلة
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-slate-300">الطابعة الافتراضية</label>
                    <button
                      type="button"
                      onClick={() => setCustomPrinterMode((v) => !v)}
                      className="text-[11px] text-blue-400 hover:text-blue-300 cursor-pointer"
                    >
                      {customPrinterMode ? 'اختيار من القائمة' : 'إدخال اسم يدوياً'}
                    </button>
                  </div>
                  {customPrinterMode ? (
                    <input
                      type="text"
                      value={form.printer_name}
                      onChange={(e) => setForm({ ...form, printer_name: e.target.value })}
                      placeholder="اسم الطابعة في النظام..."
                      className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                    />
                  ) : (
                    <select
                      value={form.printer_name}
                      onChange={(e) => setForm({ ...form, printer_name: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                    >
                      {printerNames.map((name) => {
                        const info = printers.find((p) => p.name === name);
                        return (
                          <option key={name} value={name}>
                            {name}
                            {info?.isDefault ? ' (الافتراضية بالنظام)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  )}
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">مقاس الورق الحراري</label>
                  <select
                    value={form.receipt_size}
                    onChange={(e) => setForm({ ...form, receipt_size: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  >
                    <option value="80mm">حراري 80mm</option>
                    <option value="58mm">حراري 58mm</option>
                    <option value="A4">ورق A4</option>
                  </select>
                </div>
              </div>
            </div>

            <button
              type="submit"
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>حفظ الإعدادات</span>
            </button>
          </form>
        </section>

        <section className="lg:col-span-5 space-y-6">
          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="font-bold text-white text-base">النسخ الاحتياطي والاستعادة للصيدلية</h2>
            <p className="text-xs text-slate-400">
              تصدير واستعادة كاملة لبيانات الأدوية والتشغيلات والمبيعات والمشتريات والموردين والحركات والإقفالات.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleDownloadBackup}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>تصدير نسخة احتياطية الآن</span>
              </button>

              {user.role === 'store_owner' && (
                <label className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 hover:border-blue-500 text-slate-200 text-xs font-semibold cursor-pointer">
                  <Upload className="w-4 h-4 text-blue-400" />
                  <span>استعادة من ملف JSON</span>
                  <input type="file" accept=".json" onChange={handleRestoreBackup} className="hidden" />
                </label>
              )}
            </div>
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-white font-bold text-sm">
              <Keyboard className="w-4 h-4 text-emerald-400" />
              <h2>اختصارات كاشير الصيدلية</h2>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">حذف آخر دواء من الفاتورة الحالية (دون المساس بالمخزون)</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-red-300">
                  Backspace
                </kbd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">تعديل كمية الصنف النشط مباشرة</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-emerald-300">
                  1 - 9
                </kbd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">تعليق الفاتورة الحالية</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-amber-300">
                  F4
                </kbd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">تبديل طريقة الدفع (نقدي / خدمات مصرفية)</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-blue-300">
                  F6
                </kbd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">فتح الفواتير المعلقة</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-amber-300">
                  F9
                </kbd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">إتمام البيع مباشرة</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-blue-300">
                  Enter
                </kbd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800">
                <span className="text-slate-300">مرتجع سريع للدواء المحدد بالفاتورة</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-amber-300">
                  Ctrl
                </kbd>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-slate-300">ملء الشاشة / الخروج منه</span>
                <kbd className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-700 font-mono-num text-blue-300">
                  F / ESC
                </kbd>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Automatic Code 128 Barcode Generation & Custom Label Studio */}
      <BarcodeStudioSection
        systemType="pharmacy"
        settings={settings}
        items={drugs}
        onRefreshData={onRefreshAll}
        onUpdateBarcodeConfig={async (patch) => {
          await apiRequest('/api/pharmacy/settings', {
            method: 'PUT',
            body: JSON.stringify(patch),
          });
          setForm((prev) => ({ ...prev, barcode_prefix: patch.barcode_prefix }));
          await onRefreshAll();
        }}
      />

      <SharedAdvancedSettingsSection
        systemType="pharmacy"
        apiPrefix="/api/pharmacy"
        isOwner={user.role === 'store_owner'}
        settings={settings}
        onSaved={onRefreshAll}
      />

      <CashierVisualSettingsSection
        settings={settings}
        moduleCode="pharmacy"
        logoOnly
        canEdit={user.role === 'store_owner' || Boolean(user.permissions.settings)}
        onSettingsUpdated={() => {
          onRefreshAll();
        }}
      />

      {user.role === 'store_owner' && (
        <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2 font-bold text-white text-base">
            <UserPlus className="w-5 h-5 text-emerald-400" />
            <h2>الصيادلة والموظفون والصلاحيات</h2>
          </div>

          <form onSubmit={handleAddStaff} className="bg-[#0B1120] p-4 rounded-xl border border-slate-800 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">اسم الصيدلي / الموظف</label>
                <input
                  type="text"
                  required
                  value={String(newStaff.name || '')}
                  onChange={(e) => setNewStaff({ ...newStaff, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Gmail</label>
                <input
                  type="email"
                  required
                  dir="ltr"
                  value={String(newStaff.email || '')}
                  onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white text-left outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">الهاتف</label>
                <input
                  type="text"
                  dir="ltr"
                  value={String(newStaff.phone || '')}
                  onChange={(e) => setNewStaff({ ...newStaff, phone: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white text-left font-mono-num outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">كلمة المرور (8+ أحرف)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={String(newStaff.password || '')}
                  onChange={(e) => setNewStaff({ ...newStaff, password: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800">
              <div className="flex flex-wrap gap-3 text-xs text-slate-300">
                {PHARMACY_PERMISSION_KEYS.map((perm) => (
                  <label key={perm.key} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-blue-500"
                      checked={Boolean(newStaff[perm.key])}
                      onChange={(e) => setNewStaff({ ...newStaff, [perm.key]: e.target.checked })}
                    />
                    <span>{perm.label}</span>
                  </label>
                ))}
              </div>

              <button
                type="submit"
                className="flex items-center gap-1.5 py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة صيدلي / موظف</span>
              </button>
            </div>
          </form>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">الاسم</th>
                  <th className="py-2.5 px-4">البريد</th>
                  <th className="py-2.5 px-4">الدور</th>
                  <th className="py-2.5 px-4">الحالة</th>
                  <th className="py-2.5 px-4">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {subUsers.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 px-4 font-medium text-white">{u.name}</td>
                    <td className="py-2.5 px-4 font-mono-num text-slate-300" dir="ltr">
                      {u.email}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">
                      {u.role === 'store_owner' ? 'مالك الصيدلية' : 'صيدلي / موظف'}
                    </td>
                    <td className={`py-2.5 px-4 ${u.status === 'active' ? 'text-emerald-400' : 'text-red-400'}`}>
                      {u.status === 'active' ? 'نشط' : 'موقوف'}
                    </td>
                    <td className="py-2.5 px-4">
                      {u.role !== 'store_owner' && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openEditPermissions(u)}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-blue-300 cursor-pointer flex items-center gap-1"
                          >
                            <Shield className="w-3 h-3" />
                            <span>الصلاحيات</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleSubUser(u)}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          >
                            {u.status === 'active' ? 'إيقاف' : 'تفعيل'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Edit Staff Permissions Modal */}
      {editingPermUser && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#111827] border border-slate-700 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto scroll-clean">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white">تعديل صلاحيات: {editingPermUser.name}</h3>
              <button type="button" onClick={() => setEditingPermUser(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSavePermissions} className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5 text-xs text-slate-200">
                {PHARMACY_PERMISSION_KEYS.map((perm) => (
                  <label
                    key={perm.key}
                    className="flex items-center gap-2 p-2.5 rounded-lg bg-[#0B1120] border border-slate-800 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      className="accent-blue-500"
                      checked={Boolean(editingPermsMap[perm.key])}
                      onChange={(e) =>
                        setEditingPermsMap((prev) => ({ ...prev, [perm.key]: e.target.checked }))
                      }
                    />
                    <span>{perm.label}</span>
                  </label>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingPermUser(null)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-xs cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingPerms}
                  className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                >
                  {savingPerms ? 'جاري الحفظ...' : 'حفظ الصلاحيات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {testReceiptPreview && (
        <ReceiptModal
          sale={testReceiptPreview}
          settings={buildPreviewSettings()}
          onClose={() => setTestReceiptPreview(null)}
        />
      )}
    </div>
  );
};
