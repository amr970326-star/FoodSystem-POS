export interface BusinessModuleDefinition {
  code: string;
  nameAr: string;
  subtitleAr: string;
  implemented: boolean;
  defaultCategories?: string[];
}

export const MODULE_REGISTRY: Record<string, BusinessModuleDefinition> = {
  food: {
    code: 'food',
    nameAr: 'منظومة المواد الغذائية (FoodSystem)',
    subtitleAr: 'نقاط البيع، الباركود والمنتجات اليدوية، المخزون، المشتريات، الموردين والأرباح',
    implemented: true,
    defaultCategories: ['مواد غذائية', 'مشروبات', 'معلبات', 'ألبان وأجبان', 'حلويات', 'عام'],
  },
  pharmacy: {
    code: 'pharmacy',
    nameAr: 'منظومة إدارة الصيدليات (Pharmacy System)',
    subtitleAr: 'نقاط البيع بالباركود، التشغيلات (Batches)، الصرف FEFO، تنبيهات الصلاحية والأرباح',
    implemented: true,
  },
  clothing: {
    code: 'clothing',
    nameAr: 'منظومة الملابس والأحذية',
    subtitleAr: 'واجهة ملابس سريعة بالأقسام والألوان والمقاسات والباركود والمخزون والتقارير',
    implemented: true,
    defaultCategories: ['ملابس رجالية', 'ملابس شتوية', 'بنطلونات', 'تيشيرتات', 'أحذية', 'إكسسوارات'],
  },
  cafe: {
    code: 'cafe',
    nameAr: 'منظومة الكافيهات والمقاهي',
    subtitleAr: 'واجهة لمس بمربعات المنتجات وسلة فاتورة علوية دون الاعتماد على الباركود',
    implemented: true,
    defaultCategories: ['قهوة ساخنة', 'قهوة باردة', 'مشروبات طبيعية', 'حلويات', 'معجنات', 'عام'],
  },
  cleaning: {
    code: 'cleaning',
    nameAr: 'منظومة مواد التنظيف',
    subtitleAr: 'مطابقة لمنظومة المواد الغذائية بالباركود والمربعات وتصنيفات مواد التنظيف',
    implemented: true,
    defaultCategories: ['منظفات أرضيات', 'سائل جلي', 'مساحيق غسيل', 'معقمات', 'أدوات تنظيف', 'ورق ومناديل'],
  },
  restaurant: {
    code: 'restaurant',
    nameAr: 'منظومة المطاعم وتجهيز الطلبات',
    subtitleAr: 'كاشير لمس وسلة مع نظام شيف مباشر وإشعارات تجهيز الطلبات لحظياً',
    implemented: true,
    defaultCategories: ['وجبات رئيسية', 'مشويات', 'برجر وساندويتش', 'بيتزا ومعجنات', 'مقبلات', 'مشروبات'],
  },
  bookstore: {
    code: 'bookstore',
    nameAr: 'منظومة المكتبات والقرطاسية',
    subtitleAr: 'مطابقة تماماً لمنظومة المواد الغذائية مع تصنيفات الكتب والقرطاسية',
    implemented: true,
    defaultCategories: ['الكتب', 'الدفاتر والكراسات', 'الأقلام', 'الأدوات المدرسية', 'الأدوات المكتبية', 'لوازم أخرى'],
  },
  building_materials: {
    code: 'building_materials',
    nameAr: 'منظومة مواد البناء (مؤجلة)',
    subtitleAr: 'قيد المناقشة التفصيلية لمواصفات السيراميك والمخازن المتعددة قبل التنفيذ',
    implemented: false,
  },
  perfume: {
    code: 'perfume',
    nameAr: 'منظومة العطور ومستحضرات التجميل',
    subtitleAr: 'الأحجام والتركيبات والعينات (المرحلة القادمة)',
    implemented: false,
  },
  electronics: {
    code: 'electronics',
    nameAr: 'منظومة الإلكترونيات والهواتف',
    subtitleAr: 'الأرقام التسلسلية والضمان (المرحلة القادمة)',
    implemented: false,
  },
  auto_parts: {
    code: 'auto_parts',
    nameAr: 'منظومة قطع غيار السيارات',
    subtitleAr: 'أرقام القطع والموديلات (المرحلة القادمة)',
    implemented: false,
  },
  furniture: {
    code: 'furniture',
    nameAr: 'منظومة الأثاث والأدوات المنزلية',
    subtitleAr: 'الطلبات والمخازن (المرحلة القادمة)',
    implemented: false,
  },
};
