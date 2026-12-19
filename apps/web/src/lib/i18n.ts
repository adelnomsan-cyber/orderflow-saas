/**
 * Interface language.
 *
 * `t()` reads the language from module state rather than a hook, so any component can call it
 * without being rewritten: the provider sets the language and re-renders the tree, and every
 * `t()` call in that render reads the new value. Keys are stable strings; a missing key returns
 * the English text so a gap is visible in development instead of blanking the screen.
 */
export type Language = 'en' | 'ar';

export const LANGUAGES: { value: Language; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'ar', label: 'العربية' },
];

type Entry = { en: string; ar: string };

const DICTIONARY: Record<string, Entry> = {
  // shell
  'app.name': { en: 'OrderFlow', ar: 'أوردر فلو' },
  'app.tagline': { en: 'Orders, stock and payments for your shop.', ar: 'الطلبات والمخزون والمدفوعات لمتجرك.' },
  'nav.home': { en: 'Home', ar: 'الرئيسية' },
  'nav.orders': { en: 'Orders', ar: 'الطلبات' },
  'nav.products': { en: 'Products', ar: 'المنتجات' },
  'nav.stock': { en: 'Stock', ar: 'المخزون' },
  'nav.more': { en: 'More', ar: 'المزيد' },
  'shell.noWorkspace': { en: 'No workspace', ar: 'لا يوجد متجر' },
  'shell.switchWorkspace': { en: 'Switch workspace', ar: 'تغيير المتجر' },
  'shell.signOut': { en: 'Sign out', ar: 'تسجيل الخروج' },
  'common.loading': { en: 'Loading', ar: 'جارٍ التحميل' },
  'common.starting': { en: 'Starting OrderFlow', ar: 'جارٍ تشغيل أوردر فلو' },
  'common.retry': { en: 'Try again', ar: 'حاول مرة أخرى' },
  'common.somethingWrong': { en: 'Something went wrong', ar: 'حدث خطأ ما' },
  'common.close': { en: 'Close', ar: 'إغلاق' },
  'common.back': { en: 'Back', ar: 'رجوع' },
  'common.add': { en: 'Add', ar: 'إضافة' },
  'common.cancel': { en: 'Cancel', ar: 'إلغاء' },
  'common.save': { en: 'Save', ar: 'حفظ' },
  'common.saving': { en: 'Saving...', ar: 'جارٍ الحفظ...' },
  'common.working': { en: 'Working...', ar: 'جارٍ التنفيذ...' },
  'common.creating': { en: 'Creating...', ar: 'جارٍ الإنشاء...' },
  'common.sending': { en: 'Sending...', ar: 'جارٍ الإرسال...' },
  'common.refunding': { en: 'Refunding...', ar: 'جارٍ الاسترداد...' },
  'common.search': { en: 'Search', ar: 'بحث' },
  'common.name': { en: 'Name', ar: 'الاسم' },
  'common.email': { en: 'Email', ar: 'البريد الإلكتروني' },
  'common.password': { en: 'Password', ar: 'كلمة المرور' },
  'common.quantity': { en: 'Quantity', ar: 'الكمية' },
  'common.reason': { en: 'Reason', ar: 'السبب' },
  'common.role': { en: 'Role', ar: 'الدور' },
  'common.customer': { en: 'Customer', ar: 'العميل' },
  'common.product': { en: 'Product', ar: 'المنتج' },
  'common.warehouse': { en: 'Warehouse', ar: 'المخزن' },
  'common.actions': { en: 'Actions', ar: 'إجراءات' },
  'common.yes': { en: 'Yes', ar: 'نعم' },
  'common.no': { en: 'No', ar: 'لا' },
  // auth
  'auth.signIn': { en: 'Sign in', ar: 'تسجيل الدخول' },
  'auth.createAccount': { en: 'Create account', ar: 'إنشاء حساب' },
  'auth.yourName': { en: 'Your name', ar: 'اسمك' },
  'auth.workspaceName': { en: 'Workspace name', ar: 'اسم المتجر' },
  'auth.workspaceHint': { en: 'Optional. You can create one later.', ar: 'اختياري. يمكنك إنشاء متجر لاحقًا.' },
  'auth.verifyEmail': { en: 'Verify your email', ar: 'تأكيد بريدك الإلكتروني' },
  'auth.demoAccounts': {
    en: 'Demo accounts after seeding: owner@northwind.demo or owner@kite.demo, password Str0ngPassword!23',
    ar: 'حسابات تجريبية بعد التهيئة: owner@northwind.demo أو owner@kite.demo، كلمة المرور Str0ngPassword!23',
  },
  'auth.noWorkspaceHint': { en: 'Create one from the sign-in screen.', ar: 'أنشئ متجرًا من شاشة الدخول.' },
  // dashboard
  'dashboard.today': { en: 'Today', ar: 'اليوم' },
  'dashboard.orders': { en: 'Orders', ar: 'الطلبات' },
  'dashboard.lowStock': { en: 'Low stock', ar: 'مخزون منخفض' },
  'dashboard.money': { en: 'Money', ar: 'المبالغ' },
  'dashboard.net30': { en: 'Net (30 days)', ar: 'الصافي (٣٠ يومًا)' },
  'dashboard.captured': { en: 'Captured', ar: 'المحصّل' },
  'dashboard.refunded': { en: 'Refunded', ar: 'المسترد' },
  'dashboard.paidOrders': { en: 'paid orders', ar: 'طلبات مدفوعة' },
  'dashboard.paidOrderOne': { en: 'paid order', ar: 'طلب مدفوع' },
  'dashboard.byState': { en: 'Orders by state', ar: 'الطلبات حسب الحالة' },
  'dashboard.stocked': { en: 'Everything is stocked', ar: 'كل الأصناف متوفرة' },
  'dashboard.lowStockHint': {
    en: 'Items at or below five available show up here.',
    ar: 'تظهر هنا الأصناف التي بلغ المتاح منها خمسة أو أقل.',
  },
  'dashboard.last30': { en: 'Last 30 days', ar: 'آخر ٣٠ يومًا' },
  'dashboard.stock': { en: 'Stock', ar: 'المخزون' },
  'dashboard.noWorkspace': { en: 'No workspace yet', ar: 'لا يوجد متجر بعد' },
  'dashboard.noWorkspaceHint': { en: 'Create one from the sign-in screen.', ar: 'أنشئ متجرًا من شاشة الدخول.' },
  'dashboard.noOrders': { en: 'No orders yet.', ar: 'لا توجد طلبات بعد.' },
  'dashboard.left': { en: '{count} left', ar: 'باقٍ {count}' },
  // orders
  'orders.title': { en: 'Orders', ar: 'الطلبات' },
  'orders.new': { en: 'New order', ar: 'طلب جديد' },
  'orders.filter': { en: 'Filter by state', ar: 'تصفية حسب الحالة' },
  'orders.allStates': { en: 'All states', ar: 'كل الحالات' },
  'orders.empty': { en: 'No orders yet', ar: 'لا توجد طلبات بعد' },
  'orders.emptyHint': { en: 'Add your first item to start taking orders.', ar: 'أضف أول صنف لتبدأ استقبال الطلبات.' },
  'orders.item': { en: 'item', ar: 'صنف' },
  'orders.itemOne': { en: '1 item', ar: 'صنف واحد' },
  'orders.itemTwo': { en: '2 items', ar: 'صنفان' },
  'orders.itemFew': { en: '{count} items', ar: '{count} أصناف' },
  'orders.itemMany': { en: '{count} items', ar: '{count} صنفًا' },
  'orders.expiresAt': { en: 'reservation expires {date}', ar: 'ينتهي الحجز في {date}' },
  'orders.createdAt': { en: 'Created {date}', ar: 'أُنشئ في {date}' },
  'orders.invoice': { en: 'Invoice', ar: 'الفاتورة' },
  'invoice.title': { en: 'Invoice', ar: 'فاتورة' },
  'invoice.back': { en: 'Back to the order', ar: 'رجوع إلى الطلب' },
  'invoice.print': { en: 'Print', ar: 'طباعة' },
  'invoice.billTo': { en: 'Bill to', ar: 'إلى' },
  'invoice.item': { en: 'Item', ar: 'الصنف' },
  'invoice.qty': { en: 'Qty', ar: 'الكمية' },
  'invoice.unit': { en: 'Unit price', ar: 'سعر الوحدة' },
  'invoice.line': { en: 'Line total', ar: 'إجمالي الصنف' },
  'invoice.subtotal': { en: 'Subtotal', ar: 'المجموع الفرعي' },
  'invoice.discount': { en: 'Discount', ar: 'الخصم' },
  'invoice.total': { en: 'Total', ar: 'الإجمالي' },
  'invoice.footer': { en: 'Generated by OrderFlow from the stored order. Keep it with your records.', ar: 'أُنشئت بواسطة أوردر فلو من الطلب المحفوظ. احتفظ بها مع سجلاتك.' },
  'orders.items': { en: 'Items', ar: 'الأصناف' },
  'orders.takePayment': { en: 'Take payment', ar: 'تحصيل الدفع' },
  'orders.refund': { en: 'Refund', ar: 'استرداد' },
  'orders.startProcessing': { en: 'Start processing', ar: 'بدء التجهيز' },
  'orders.markShipped': { en: 'Mark shipped', ar: 'تحديد كمشحون' },
  'orders.markDelivered': { en: 'Mark delivered', ar: 'تحديد كمُسلَّم' },
  'orders.closed': { en: 'This order is closed. Nothing left to do.', ar: 'هذا الطلب مغلق. لا يوجد إجراء متبقٍ.' },
  'orders.noPayment': { en: 'No payment attempt yet.', ar: 'لا توجد محاولة دفع بعد.' },
  'orders.createReserve': { en: 'Create order and reserve stock', ar: 'إنشاء الطلب وحجز المخزون' },
  'orders.chooseCustomer': { en: 'Choose a customer', ar: 'اختر عميلًا' },
  'orders.chooseProduct': { en: 'Choose a product', ar: 'اختر منتجًا' },
  'orders.chooseProductFirst': { en: 'Choose a product first', ar: 'اختر منتجًا أولًا' },
  'orders.chooseWarehouseFirst': { en: 'Choose a warehouse first', ar: 'اختر مخزنًا أولًا' },
  'orders.enterQuantity': { en: 'Enter a quantity', ar: 'أدخل الكمية' },
  'orders.newCustomer': { en: 'New customer', ar: 'عميل جديد' },
  'orders.attempt': { en: 'Attempt', ar: 'محاولة' },
  'orders.number': { en: 'Order', ar: 'طلب' },
  'orders.shippedOn': { en: 'Shipped', ar: 'شُحن في' },
  'orders.deliveredOn': { en: 'Delivered', ar: 'سُلّم في' },
  'orders.payments': { en: 'Payments', ar: 'المدفوعات' },
  'orders.refundAmount': { en: 'Refund amount ({currency})', ar: 'مبلغ الاسترداد ({currency})' },
  'orders.refundHint': {
    en: 'A full refund cancels a paid order through the refund workflow.',
    ar: 'الاسترداد الكامل يلغي الطلب المدفوع عبر مسار الاسترداد.',
  },
  // products
  'products.title': { en: 'Products', ar: 'المنتجات' },
  'products.empty': { en: 'No products yet', ar: 'لا توجد منتجات بعد' },
  'products.emptyHint': { en: 'Create one above; stock is reserved in the same transaction.', ar: 'أنشئ منتجًا بالأعلى؛ يُحجز المخزون في نفس العملية.' },
  'products.search': { en: 'Name or SKU', ar: 'الاسم أو رمز الصنف' },
  'products.sku': { en: 'SKU', ar: 'رمز الصنف' },
  'products.price': { en: 'Price', ar: 'السعر' },
  'products.save': { en: 'Save product', ar: 'حفظ المنتج' },
  'products.new': { en: 'Add', ar: 'إضافة' },
  // stock
  'stock.title': { en: 'Stock', ar: 'المخزون' },
  'stock.emptyHint': { en: 'Receive stock below and it shows up here.', ar: 'أضف مخزونًا بالأسفل وسيظهر هنا.' },
  'stock.apply': { en: 'Apply adjustment', ar: 'تطبيق التسوية' },
  'stock.receiveAdjust': { en: 'Receive or adjust', ar: 'إضافة أو تسوية' },
  'stock.receive': { en: 'Receive stock', ar: 'إضافة مخزون' },
  'stock.reasonHint': { en: 'Positive to receive, negative to write off.', ar: 'قيمة موجبة للإضافة وسالبة للشطب.' },
  // team
  'team.title': { en: 'Team and roles', ar: 'الفريق والأدوار' },
  'team.invite': { en: 'Invite someone', ar: 'دعوة شخص' },
  'team.members': { en: 'Members', ar: 'الأعضاء' },
  'team.sendInvitation': { en: 'Send invitation', ar: 'إرسال الدعوة' },
  'team.invitationSent': { en: 'Invitation sent by email.', ar: 'تم إرسال الدعوة بالبريد.' },
  'team.inviteEmail': { en: 'Email to invite', ar: 'بريد المدعو' },
  // audit
  'audit.title': { en: 'Audit log', ar: 'سجل التدقيق' },
  'audit.noAccess': { en: 'Your role cannot read the audit log.', ar: 'دورك لا يسمح بالاطلاع على سجل التدقيق.' },
  'audit.nothing': { en: 'Nothing recorded yet', ar: 'لا يوجد شيء مسجّل بعد' },
  // analytics
  'analytics.title': { en: 'Analytics', ar: 'التحليلات' },
  'analytics.noAccess': { en: 'Your role cannot read financial reports.', ar: 'دورك لا يسمح بالاطلاع على التقارير المالية.' },
  'analytics.period': { en: 'Period', ar: 'الفترة' },
  'analytics.range7': { en: '7 days', ar: '٧ أيام' },
  'analytics.range30': { en: '30 days', ar: '٣٠ يومًا' },
  'analytics.range90': { en: '90 days', ar: '٩٠ يومًا' },
  'analytics.netRevenue': { en: 'Net revenue', ar: 'صافي الإيرادات' },
  'analytics.vsPrevious': { en: 'vs the previous period', ar: 'مقارنة بالفترة السابقة' },
  'analytics.noComparison': { en: 'No previous period to compare with', ar: 'لا توجد فترة سابقة للمقارنة' },
  'analytics.refundRate': { en: 'Refund rate', ar: 'نسبة الاسترداد' },
  'analytics.averageOrder': { en: 'Average order', ar: 'متوسط الطلب' },
  'analytics.noValue': { en: 'Not available', ar: 'غير متاح' },
  'analytics.daily': { en: 'Money by day', ar: 'المبالغ حسب اليوم' },
  'analytics.dailyHint': { en: 'Every day in the period, including the days with no sales.', ar: 'كل يوم في الفترة، بما في ذلك الأيام التي لا مبيعات فيها.' },
  'analytics.dayAmount': { en: '{date}: {amount}', ar: 'مبلغ {date}: {amount}' },
  'analytics.peak': { en: 'Best day {amount}', ar: 'أفضل يوم {amount}' },
  'analytics.topProducts': { en: 'Top products', ar: 'أفضل المنتجات' },
  'analytics.nothingSold': { en: 'Nothing sold in this period', ar: 'لا مبيعات في هذه الفترة' },
  'analytics.nothingSoldHint': { en: 'Paid orders only; a declined payment never counts.', ar: 'الطلبات المدفوعة فقط؛ الدفع المرفوض لا يُحتسب.' },
  'analytics.customers': { en: 'Customers', ar: 'العملاء' },
  'analytics.customersBack': { en: '{repeat} of {customers} bought more than once', ar: '{repeat} من {customers} اشتروا أكثر من مرة' },
  'analytics.noCustomers': { en: 'No paid customers in this period', ar: 'لا يوجد عملاء دافعون في هذه الفترة' },
  'analytics.repeatRate': { en: 'Repeat rate', ar: 'نسبة التكرار' },
  'analytics.stock': { en: 'Stock on hand', ar: 'المخزون المتوفر' },
  'analytics.unitsOnHand': { en: 'Units on hand', ar: 'الوحدات المتوفرة' },
  'analytics.stockValue': { en: 'Value at selling price', ar: 'القيمة بسعر البيع' },
  'analytics.unitOne': { en: '1 unit', ar: 'وحدة واحدة' },
  'analytics.unitTwo': { en: '2 units', ar: 'وحدتان' },
  'analytics.unitFew': { en: '{count} units', ar: '{count} وحدات' },
  'analytics.unitMany': { en: '{count} units', ar: '{count} وحدة' },
  // discounts
  'discounts.title': { en: 'Discounts', ar: 'الخصومات' },
  'discounts.open': { en: 'Discount codes', ar: 'أكواد الخصم' },
  'discounts.hint': {
    en: 'One code per order. Codes do not stack, and nothing is applied automatically.',
    ar: 'كود واحد لكل طلب. لا تُجمع الأكواد، ولا يُطبَّق شيء تلقائيًا.',
  },
  'discounts.new': { en: 'New code', ar: 'كود جديد' },
  'discounts.code': { en: 'Code', ar: 'الكود' },
  'discounts.kind': { en: 'Type', ar: 'النوع' },
  'discounts.percentage': { en: 'Percentage', ar: 'نسبة مئوية' },
  'discounts.fixed': { en: 'Fixed amount', ar: 'مبلغ ثابت' },
  'discounts.percent': { en: 'Percent off', ar: 'نسبة الخصم' },
  'discounts.amount': { en: 'Amount off', ar: 'قيمة الخصم' },
  'discounts.minOrder': { en: 'Minimum order', ar: 'أقل قيمة للطلب' },
  'discounts.usageLimit': { en: 'Total uses', ar: 'عدد الاستخدامات' },
  'discounts.perCustomer': { en: 'Uses per customer', ar: 'استخدامات لكل عميل' },
  'discounts.endsAt': { en: 'Ends', ar: 'ينتهي' },
  'discounts.create': { en: 'Create code', ar: 'إنشاء الكود' },
  'discounts.empty': { en: 'No discount codes yet', ar: 'لا توجد أكواد خصم بعد' },
  'discounts.emptyHint': { en: 'Create one above and type it on an order.', ar: 'أنشئ كودًا بالأعلى ثم اكتبه في الطلب.' },
  'discounts.active': { en: 'Active', ar: 'مفعّل' },
  'discounts.inactive': { en: 'Inactive', ar: 'معطّل' },
  'discounts.deactivate': { en: 'Deactivate', ar: 'تعطيل' },
  'discounts.activate': { en: 'Activate', ar: 'تفعيل' },
  'discounts.used': { en: 'used', ar: 'مستخدم' },
  'discounts.usedOf': { en: '{used} of {limit} used', ar: '{used} من {limit} مستخدم' },
  'discounts.usedOnly': { en: '{used} used', ar: '{used} مستخدم' },
  'discounts.noLimit': { en: 'No limit', ar: 'بلا حد' },
  'discounts.codeAtOrder': { en: 'Discount code', ar: 'كود الخصم' },
  'discounts.codeHint': { en: 'Optional. It is checked when the order is created.', ar: 'اختياري. يُتحقق منه عند إنشاء الطلب.' },
  'discounts.codePlaceholder': { en: 'e.g. SPRING25', ar: 'مثال: SPRING25' },
  'discounts.apply': { en: 'Apply code', ar: 'تطبيق الكود' },
  'discounts.applied': { en: 'Discount', ar: 'الخصم' },
  'discounts.subtotal': { en: 'Subtotal', ar: 'الإجمالي قبل الخصم' },
  'discounts.total': { en: 'Total due', ar: 'المطلوب دفعه' },
  // settings
  'settings.title': { en: 'Settings', ar: 'الإعدادات' },
  'settings.open': { en: 'Open settings', ar: 'فتح الإعدادات' },
  'more.workspace': { en: 'Workspace', ar: 'المتجر' },
  'more.last30': { en: 'Last 30 days', ar: 'آخر ٣٠ يومًا' },
  'more.net': { en: 'Net', ar: 'الصافي' },
  'settings.appearance': { en: 'Appearance', ar: 'المظهر' },
  'settings.theme': { en: 'Theme', ar: 'السمة' },
  'settings.themeLight': { en: 'Light', ar: 'فاتح' },
  'settings.themeDark': { en: 'Dark', ar: 'داكن' },
  'settings.language': { en: 'Language', ar: 'اللغة' },
  'settings.languageHint': { en: 'Applies to the whole interface and to Arabic right-to-left layout.', ar: 'يُطبَّق على الواجهة كاملة، مع تخطيط من اليمين إلى اليسار للعربية.' },
  'settings.saved': { en: 'Saved', ar: 'تم الحفظ' },
  'settings.account': { en: 'Account', ar: 'الحساب' },
  'settings.workspace': { en: 'Workspace', ar: 'المتجر' },
  'settings.security': { en: 'Security', ar: 'الأمان' },
  'settings.mfaOff': { en: 'Two-factor is off', ar: 'التحقق بخطوتين معطّل' },
  'settings.mfaOn': { en: 'Two-factor is on', ar: 'التحقق بخطوتين مفعّل' },
  'settings.mfaHint': { en: 'Manage it from the API for now; the screen lands with the next release.', ar: 'يمكن إدارته عبر الواجهة البرمجية حاليًا؛ ستصل الشاشة في الإصدار القادم.' },
  // roles
  'role.OWNER': { en: 'Owner', ar: 'مالك' },
  'role.MANAGER': { en: 'Manager', ar: 'مدير' },
  'role.STAFF': { en: 'Staff', ar: 'موظف' },
  'role.VIEWER': { en: 'Viewer', ar: 'مشاهد' },
  // order and payment states
  'state.PENDING_PAYMENT': { en: 'pending payment', ar: 'بانتظار الدفع' },
  'state.PAID': { en: 'paid', ar: 'مدفوع' },
  'state.PROCESSING': { en: 'processing', ar: 'قيد التجهيز' },
  'state.SHIPPED': { en: 'shipped', ar: 'مشحون' },
  'state.DELIVERED': { en: 'delivered', ar: 'مُسلَّم' },
  'state.CANCELLED': { en: 'cancelled', ar: 'ملغى' },
  'state.EXPIRED': { en: 'expired', ar: 'منتهي' },
  'state.CAPTURED': { en: 'captured', ar: 'محصّل' },
  'state.PENDING': { en: 'pending', ar: 'معلّق' },
  'state.FAILED': { en: 'failed', ar: 'فاشل' },
  'state.UNKNOWN': { en: 'unknown', ar: 'غير معروف' },
  'state.ACTIVE': { en: 'active', ar: 'نشط' },
  'state.SUSPENDED': { en: 'suspended', ar: 'موقوف' },
  // error codes the API returns
  'error.INSUFFICIENT_STOCK': { en: 'Not enough stock available.', ar: 'لا يوجد مخزون كافٍ.' },
  'error.INVALID_STATE_TRANSITION': { en: 'That step is not allowed from the current state.', ar: 'هذه الخطوة غير مسموحة من الحالة الحالية.' },
  'error.IDEMPOTENCY_CONFLICT': { en: 'That request was already used with different data.', ar: 'تم استخدام هذا الطلب سابقًا ببيانات مختلفة.' },
  'error.UNAUTHENTICATED': { en: 'Please sign in again.', ar: 'يرجى تسجيل الدخول مرة أخرى.' },
  'error.FORBIDDEN': { en: 'Your role does not allow this.', ar: 'دورك لا يسمح بهذا الإجراء.' },
  'error.NOT_FOUND': { en: 'Not found.', ar: 'غير موجود.' },
  'error.VALIDATION_FAILED': { en: 'Please check the values you entered.', ar: 'يرجى مراجعة القيم المدخلة.' },
  'error.MFA_REQUIRED': { en: 'Enter your two-factor code.', ar: 'أدخل رمز التحقق بخطوتين.' },
  'error.RATE_LIMITED': { en: 'Too many attempts. Wait a moment.', ar: 'محاولات كثيرة. انتظر قليلًا.' },
  'error.REFUND_EXCEEDS_CAPTURED': { en: 'That is more than what was captured.', ar: 'المبلغ أكبر من المحصّل.' },
  'error.DISCOUNT_NOT_FOUND': { en: 'That code does not exist.', ar: 'هذا الكود غير موجود.' },
  'error.DISCOUNT_INACTIVE': { en: 'That code is no longer available.', ar: 'هذا الكود لم يعد متاحًا.' },
  'error.DISCOUNT_NOT_STARTED': { en: 'That code is not active yet.', ar: 'هذا الكود لم يبدأ بعد.' },
  'error.DISCOUNT_EXPIRED': { en: 'That code has expired.', ar: 'انتهت صلاحية هذا الكود.' },
  'error.DISCOUNT_MINIMUM_NOT_MET': { en: 'The order is below the minimum for that code.', ar: 'قيمة الطلب أقل من الحد الأدنى لهذا الكود.' },
  'error.DISCOUNT_EXHAUSTED': { en: 'That code has reached its usage limit.', ar: 'وصل هذا الكود إلى حد الاستخدام.' },
  'error.DISCOUNT_CUSTOMER_LIMIT': { en: 'This customer has already used that code.', ar: 'استخدم هذا العميل الكود من قبل.' },
  'error.DISCOUNT_ALREADY_APPLIED': { en: 'This order already has a discount; codes do not stack.', ar: 'هذا الطلب عليه خصم بالفعل؛ لا تُجمع الأكواد.' },
  'error.DISCOUNT_ZERO_TOTAL': { en: 'That code would make the order free; nothing would be left to pay.', ar: 'هذا الكود يجعل الطلب مجانيًا؛ لن يتبقى مبلغ للدفع.' },
};

let current: Language = 'en';

export function setLanguage(language: Language): void {
  current = language;
}

export function getLanguage(): Language {
  return current;
}

export function isRtl(language: Language = current): boolean {
  return language === 'ar';
}

/** The text for a key. A missing key returns its own name so a gap is obvious, never blank. */
export function t(key: string, params?: Record<string, string | number>): string {
  const entry = DICTIONARY[key];
  const text = entry ? entry[current] : key;
  if (!params) return text;
  return Object.entries(params).reduce((acc, [name, value]) => acc.replaceAll(`{${name}}`, String(value)), text);
}

/**
 * Arabic counts by its own rules: one, two, a few (3-10) and many (11+), each with a different
 * word. English collapses to singular and plural. Anything joining a number to a unit goes
 * through a helper like this rather than a template string, so a count can never come apart from
 * its unit or leave an English word inside an Arabic line.
 */
export function itemCountLabel(count: number): string {
  if (current === 'ar') {
    if (count === 1) return t('orders.itemOne');
    if (count === 2) return t('orders.itemTwo');
    if (count >= 3 && count <= 10) return t('orders.itemFew', { count });
    return t('orders.itemMany', { count });
  }
  return count === 1 ? t('orders.itemOne') : t('orders.itemFew', { count });
}

/** Units sold, with Arabic's own plural rules for the count. */
export function unitCountLabel(count: number): string {
  if (current === 'ar') {
    if (count === 1) return t('analytics.unitOne');
    if (count === 2) return t('analytics.unitTwo');
    if (count >= 3 && count <= 10) return t('analytics.unitFew', { count });
    return t('analytics.unitMany', { count });
  }
  return count === 1 ? t('analytics.unitOne') : t('analytics.unitFew', { count });
}

/** A percentage with its sign, to one decimal, in the interface language. */
export function formatPercent(value: number): string {
  const locale = current === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const formatted = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    Math.abs(value),
  );
  return `${value < 0 ? '-' : '+'}${formatted}%`;
}

/** A rate such as a refund rate: one decimal, no sign, because a rate is never negative. */
export function formatRate(value: number): string {
  const locale = current === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)}%`;
}

/**
 * Dates in the interface language, built from explicit parts.
 *
 * Not one Intl call with a field set: `ar-EG` renders a date as day/month/year but the same
 * locale renders date+time as month/day plus a 12-hour clock, which put two different date
 * shapes on two screens of the same app. Every date here is day/month/year with Latin digits
 * (what shops here read), and every time is a 24-hour clock, so the list and the detail page
 * cannot disagree again.
 */
const dateParts = (value: string | Date, options: Intl.DateTimeFormatOptions): Record<string, string> => {
  const date = value instanceof Date ? value : new Date(value);
  const locale = current === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const parts = new Intl.DateTimeFormat(locale, options).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
};

/** A date: 17/12/2026, in both languages. */
export function formatDate(value: string | Date): string {
  const parts = dateParts(value, { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${parts.day}/${parts.month}/${parts.year}`;
}

/** A date and a 24-hour time: 17/12/2026 21:37, the date part identical to formatDate. */
export function formatDateTime(value: string | Date): string {
  const parts = dateParts(value, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/** For tests and for a quick completeness check: keys that exist at all. */
export function translationKeys(): string[] {
  return Object.keys(DICTIONARY);
}
