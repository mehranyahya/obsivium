---
type: guide
aliases:
  - راهنمای کاربری
  - آموزش Obsivium
  - Obsivium Manual
---

# راهنمای جامع و عملی OBSIVIUM

[[00 Home|Home]] · [[Sync and Recovery|Sync & Recovery]]

## فهرست مطالب

1. [[#بخش ۱: شروع سریع ۵ دقیقه‌ای و تله‌های نصب اولیه]]
2. [[#بخش ۲: نقشهٔ پوشه‌ها و جدول تصمیم سریع «کجا بنویسم؟»]]
3. [[#بخش ۳: سه سناریوی واقعی قدم‌به‌قدم]]
4. [[#بخش ۴: مرجع فشردهٔ فرمان‌ها، میانبرها، موبایل و داشبوردها]]
5. [[#بخش ۵: قوانین سیستم و جدول عیب‌یابی فوری]]
6. [[#بخش ۶: ماژول‌های اختیاری (OCR پی‌دی‌اف، Syncthing و بکاپ)]]

---

## بخش ۱: شروع سریع ۵ دقیقه‌ای و تله‌های نصب اولیه

OBSIVIUM طوری طراحی شده که تمام یادداشت‌برداری روزانه، دانشگاهی و مرور دانش بدون اینترنت، اشتراک پولی یا کلید API روی کامپیوتر و گوشی کار کند. پیش از شروع، بخش ضروری را از ابزارهای اختیاری جدا کنید:

| سطح سامانه | اجزای درگیر | کاربرد عملی |
| :--- | :--- | :--- |
| **هستهٔ ضروری (۱۰۰٪ آفلاین)** | فقط نرم‌افزار **Obsidian** + دو پلاگین محلی `obsivium` و `ivium-dates` + اسنیپت `ivium-rtl.css` | ثبت سریع، ارتقای یادداشت، چرخهٔ دانشگاه، تاریخ شمسی-میلادی، BiDi خودکار و ۷ فایل Bases، شامل ۵ نمای داشبورد و ۲ فایل زمینه‌ای |
| **ماژول‌های اختیاری** | **Web Clipper**، **Omnisearch**، **Text Extractor**، **Syncthing / Remotely Save**، `scripts/pdf_to_md.py` و `Backup-Vault.ps1` | کلیپ مستقیم از مرورگر، جست‌وجوی داخل PDF و تصویر، همگام‌سازی موبایل، OCR هوشمند و بکاپ ZIP |

### مراحل راه‌اندازی اولیه

**روی ویندوز:**
1. فایل `obsivium.zip` (یا مخزن کامل) را در مسیری **خارج از** پوشه‌های همگام‌سازی لحظه‌ای مثل OneDrive/Google Drive و خارج از درخت کاری Git استخراج کنید (مثلاً `<ExtractDir>\obsivium`).
2. در Obsidian گزینهٔ **Open folder as vault** را بزنید، پوشهٔ `obsivium` را انتخاب کنید و در پیام امنیتی روی **Trust author and enable plugins** کلیک کنید.
3. برای تجربهٔ کامل دسکتاپ، در صفحهٔ `00 Home.md` مطمئن شوید دکمه‌های `Quick Capture`، `New Knowledge` و جدول‌های `Home.base` بدون خطا رندر می‌شوند و پس از فشردن `Ctrl+Shift+I` در تب Console خطای قرمزی از پلاگین‌ها وجود ندارد.
4. *(اختیاری)* برای نصب **Omnisearch** و **Text Extractor** و کپی خودکار `.stignore` به کلیپ‌بورد، توجه کنید که `Start-Setup.bat` **فقط** پوشهٔ `obsivium/` داخلِ خود مخزن را هدف می‌گیرد؛ برای هر والت خارجی یا زنده باید `Setup-Windows.ps1` را با `-VaultPath "<VaultPath>"` از PowerShell اجرا کنید (فلگ `-ExecutionPolicy Bypass` فقط برای اسکریپت‌های محلیِ مورد اعتماد است): `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\Setup-Windows.ps1" -VaultPath "<VaultPath>"`.
5. *(اختیاری)* فایل `web-clipper-inbox.json` در **ریشهٔ مخزن** قرار دارد (درون `obsivium.zip` نیست، پس در صورت دریافت `obsivium.zip` آن را جداگانه از مخزن بگیرید) و با این مسیر وارد افزونهٔ مرورگر می‌شود: `Web Clipper → Settings → select any template → Import → select JSON → choose OBSIVIUM Inbox`.

**تنظیمات هسته‌ای فعال در پروفایل پیش‌فرض (`core-plugins.json` و `appearance.json`):**
در پیکربندی پیش‌فرض والت، پلاگین‌های هسته‌ای `file-explorer`، `global-search`، `switcher`، `backlink`، `outgoing-link`، `page-preview`، `daily-notes`، `templates`، `note-composer`، `command-palette`، `outline`، `file-recovery`، `canvas`، `properties`، `bookmarks` و `bases` روشن هستند و اسنیپت‌های `ivium-font`، `ivium-calm` و `ivium-rtl` به‌صورت خودکار فعال شده‌اند.

**روی مک و لینوکس:**
1. پوشهٔ استخراج‌شدهٔ `obsivium` را در `<VaultPath>` قرار دهید و در Obsidian گزینهٔ **Open folder as vault** را انتخاب کنید.
2. پس از بازشدن والت، از `Settings → Community plugins` حالت **Restricted Mode** را خاموش کنید و پلاگین‌های **Obsivium** (`obsivium`) و **OBSIVIUM Dates** (`ivium-dates`) را فعال نمایید.

**روی اندروید (دقیقاً به این ترتیب):**
1. پوشهٔ `obsivium` را در حافظهٔ اشتراکی گوشی قرار دهید (از طریق استخراج `obsivium.zip` یا همگام‌سازی با Syncthing-Fork).
2. در Obsidian موبایل گزینهٔ `Device storage` (حافظهٔ اشتراکی برای Syncthing) را انتخاب کنید.
3. مجوز دسترسی به حافظه و فایل‌ها (storage/file access) را تأیید نمایید.
4. پوشهٔ استخراج‌شدهٔ `obsivium` را به‌عنوان والت باز کنید.
5. **پس از بازشدن والت**، به `Settings → Community plugins` بروید، **Restricted Mode** را خاموش کنید و پلاگین‌های `obsivium` (**Obsivium**) و `ivium-dates` (**OBSIVIUM Dates**) را فعال نمایید.

### ۳ تلهٔ واقعی تازه‌کارها (و راه حل فوری)

1. **نسخهٔ قدیمی Obsidian:** پلاگین داخلی `obsivium` به حداقل نسخهٔ **`1.10.3`** Obsidian نیاز دارد (`minAppVersion: "1.10.3"` در `manifest.json`؛ و `ivium-dates` حداقل `1.5.7`) و داشبوردها از قابلیت هسته‌ای **Bases** استفاده می‌کنند. اگر نماهای جدول باز نمی‌شوند یا فرمان‌ها اجرا نمی‌شوند، ابتدا Obsidian را در همهٔ دستگاه‌ها به‌روز کنید.
2. **روشن‌ماندن Restricted Mode:** اگر هنگام باز کردن اول والت گزینهٔ اعتماد به پلاگین‌ها را رد کنید، دکمه‌های `ivium-create` به‌صورت بلوک کد خام نمایش داده می‌شوند و میانبرهای افزونه‌های غیراهسته‌ای کار نمی‌کنند (میانبرهای پلاگین‌های هسته‌ای مانند `Mod+M` و `Mod+Alt+T` همچنان کار می‌کنند). از `Settings → Community plugins` دکمهٔ Turn on community plugins را بزنید.
3. **جا ماندن پوشهٔ مخفی `.obsidian` هنگام کپی به موبایل:** در مدیر فایل‌ها پوشه‌هایی که با نقطه شروع می‌شوند (`.obsidian` و `.stignore`) مخفی هستند. در کپی دستی بین کامپیوتر و اندروید بدون فعال‌کردن نمایش فایل‌های مخفی، پلاگین‌ها و تنظیمات میانبر جا می‌مانند. همیشه انتقال را با نمایش فایل‌های مخفی، استخراج مستقیم `obsivium.zip` روی دستگاه مقصد یا از طریق Syncthing انجام دهید.

### تمرین اول: ثبت سریع و ارتقا (مثال عینی قبل و بعد)

۱. کلید `Ctrl+Shift+Space` (`Mod+Shift+Space`) را بزنید تا یادداشت جدیدی در `00 Inbox/` با نام زمانی `YYYY-MM-DD-HHMMSS.md` باز شود. در ویرایشگر **فقط بدنهٔ یادداشت** (یک هدینگ H1 واقعی فارسی/انگلیسی و سطرهای بدنه) را بنویسید:

```markdown
# الگوریتم جستجوی دودویی (Binary Search)

در آرایهٔ مرتب فضای جست‌وجو در هر گام نصف می‌شود و پیچیدگی زمانی $O(\log n)$ دارد.
```

> [!WARNING]
> بلوک YAML بالای یادداشت به‌عنوان **ویژگی‌های پنهان و خودکار (`Properties`)** توسط پلاگین ساخته می‌شود (در `app.json` مقدار `propertiesInDocument: "hidden"` تنظیم شده است). **هرگز بلوک YAML تکراری داخل بدنهٔ یادداشت پیست نکنید**؛ چون اگر اولین خط غیرخالیِ بدنه به‌جای `# هدینگ` با `---` آغاز شود، استخراج نام فایل از روی H1 از کار می‌افتد و یادداشت با همان نام زمانی باقی می‌ماند.

**قبل — محتوای خام فایل روی دیسک (`00 Inbox/2026-12-14-093000.md` با ویژگی‌های پنهان خودکار):**

```markdown
---
type: knowledge
date: 2026-12-14
date_shamsi: "1405-09-23"
aliases: []
related: []
---

# الگوریتم جستجوی دودویی (Binary Search)

در آرایهٔ مرتب فضای جست‌وجو در هر گام نصف می‌شود و پیچیدگی زمانی $O(\log n)$ دارد.
```

۲. حالا کلید `Ctrl+Alt+X` (`Expand Note`) را بزنید و از منوی بازشده **`Knowledge — 40 Knowledge`** را انتخاب کنید.

**بعد (منتقل و تکمیل‌شده در `40 Knowledge/الگوریتم جستجوی دودویی (Binary Search).md`):**

```markdown
---
type: knowledge
date: 2026-12-14
date_shamsi: "1405-09-23"
aliases: []
related: []
---

# الگوریتم جستجوی دودویی (Binary Search)

در آرایهٔ مرتب فضای جست‌وجو در هر گام نصف می‌شود و پیچیدگی زمانی $O(\log n)$ دارد.

## Summary

## Notes
```

> [!NOTE]
> استخراج نام فایل از روی `# هدینگ` خط اول غیرخالی **فقط** برای فایل‌های داخل `00 Inbox/` با نام زمانی `YYYY-MM-DD-HHMMSS` انجام می‌شود. برش‌های وب، فایل‌های دستی داخل `00 Inbox/` یا یادداشت‌های خارج از اینباکس عمداً با همان نام خود منتقل یا تکمیل می‌شوند.

---

## بخش ۲: نقشهٔ پوشه‌ها و جدول تصمیم سریع «کجا بنویسم؟»

معماری OBSIVIUM روی **۸ پوشهٔ بسته** بنا شده است (ساخت زیرپوشه‌های جدید خارج از این نقشه مجاز نیست):

| پوشه / فایل | نقش و محتوا | قواعد ساختاری کلیدی |
| :--- | :--- | :--- |
| `00 Inbox/` | ثبت سریع و برش‌های وب | پوشهٔ پیش‌فرض ساخت یادداشت در `app.json`؛ صف انتظار پیش از `Expand Note` |
| `10 Daily/` | گزارش‌های روزانه (`type: daily`) | قالب نام `YYYY-MM-DD.md`؛ مسیر محافظت‌شده در برابر `Expand Note` |
| `20 Projects/` | پروژه‌های دارای پایان مشخص (`type: project`) | کاملاً مسطح؛ مقادیر `status`: `active` \| `done` \| `archived` |
| `30 Areas/` | حوزه‌های مستمر زندگی (`type: area`) | پوشهٔ اصلی مسطح؛ تنها زیرپوشهٔ مجاز `30 Areas/University/` (`Terms`, `Courses`, `Sessions`) |
| `40 Knowledge/` | دانش (`knowledge`)، موضوع (`topic`) و تمرین (`exercise`) | کاملاً مسطح؛ تمرین‌ها همیشه با پیشوند `EX - ` آغاز می‌شوند |
| `50 Library/` | منابع مطالعاتی (`type: source`) | سطح اصلی مسطح؛ زیرپوشهٔ `PDF Extracts/` منحصراً برای خروجی OCR است و در داشبوردها نمی‌آید |
| `90 Attachments/` | پیوست‌ها و `90 Attachments/PDFs/` | پوشهٔ پیش‌فرض پیوست‌ها و صف اختیاری OCR دسته‌ای |
| `99 System/` + `00 Home.md` | قالب‌ها، نماهای `.base`، داشبوردها و مستندات | محافظت‌شده؛ هرگز دستی درون یادداشت‌ها کدبلاک مستقیم `base` ننویسید |

> [!IMPORTANT]
> نام یک `Area` و یک `Topic` هرگز نباید تکراری باشد. دسته‌بندی موضوعی فقط با لینک‌دادن به یادداشت `Topic` داخل `related` انجام می‌شود؛ برچسب‌های `tags` فقط برای ویژگی‌های متعامد مانند `#idea`، `#mistake`، `#exam`، `#important` و `#question` هستند.

### جدول فیلدهای YAML و مقادیر بسته (`Templates/` و `types.json`)

| نوع (`type`) | فیلدهای کلیدی | مقادیر مجاز بسته (`status` / `source_type`) |
| :--- | :--- | :--- |
| `knowledge` | `type`, `date`, `date_shamsi`, `aliases`, `related` | بدون `status` |
| `topic` | `type`, `date`, `date_shamsi`, `aliases`, `related` | بدون `status` (بخش‌های مرتبط در `Entity-Context.base`) |
| `exercise` | فیلدهای `knowledge` + `status` | `status`: `todo` (پیش‌فرض) \| `review` \| `solved` |
| `source` | `source_type`, `status`, `url`, `attachment`, `date`, `date_shamsi`, `aliases`, `related` | `source_type`: `article` \| `book` \| `video` \| `paper` \| `doc` \| `podcast` \| `tool`؛ `status`: `to-read` \| `reading` \| `read` \| `archived` |
| `project` / `area` / `term` | فیلدهای پایه + `status` | `status`: `active` (پیش‌فرض) \| `done` \| `archived` |
| `course` | فیلدهای `term` + `term` (ویکی‌لینک ترم) | `status`: `active` (پیش‌فرض) \| `done` \| `archived` |
| `session` | `course` (ویکی‌لینک درس), `session_no` (عدد صحیح مثبت) | بدون `status` |
| `daily` | `type`, `date`, `date_shamsi`, `aliases` (فاقد `related`) | بدون `status` |
| `pdf-extract` | `source_pdf`, `source_sha256`, `total_pages`, `extracted_pages`, `status`, `model`, `date`, `date_shamsi` | `status`: `partial` \| `complete` (و `source_path_sha256` برای فایل‌های بیرون والت) |

### جدول تصمیم سریع «کجا بنویسم؟»

| وضعیت واقعی شما | `type` | پوشهٔ مقصد | فرمان یا میانبر ساخت |
| :--- | :--- | :--- | :--- |
| ایدهٔ خام، نکتهٔ فوری یا متن موقت | `knowledge` | `00 Inbox/` ← مقصد نهایی | `Mod+Shift+Space` ← سپس `Mod+Alt+X` |
| جزوهٔ جلسهٔ کلاس یا یادداشت نشست | `session` | `30 Areas/University/Sessions/` | `New Session` از داخل یادداشت درس |
| تمرین درسی یا مسئلهٔ حل‌کردنی | `exercise` | `40 Knowledge/` (`EX - `) | `Mod+Alt+E` (`New Exercise`) |
| مفهوم مستقل، فرمول یا جمع‌بندی | `knowledge` | `40 Knowledge/` | `New Knowledge` از داخل `Session` / `Course` / `Exercise` |
| کتاب، مقاله، ویدیو، مستند یا ابزار | `source` | `50 Library/` | `New Source` یا Web Clipper ← `Expand Note` |
| برنامه و لاگ روزمره | `daily` | `10 Daily/` | `Mod+Alt+D` (`Open Today's Daily Note`) |
| پروژهٔ دارای هدف و پایان مشخص | `project` | `20 Projects/` | `New Project` از `Projects.md` یا داخل `Area` |
| حوزهٔ مستمر زندگی (بدون تداخل با `Topic`) | `area` | `30 Areas/` | `New Area` |
| شاخهٔ علمی برای گردآوری دانش | `topic` | `40 Knowledge/` | `New Topic` از `Knowledge.md` |
| راهنما و مستندات سیستمی | `guide` | `99 System/Reference/` | ساخت دستی با `type: guide` |

---

## بخش ۳: سه سناریوی واقعی قدم‌به‌قدم

### سناریوی ۱: دانشگاه از صفر تا مرور شب امتحان

1. **ساخت ترم (`Term`):** به `99 System/Dashboards/University.md` بروید و دکمهٔ **New Term** را بزنید و نام `T4` را وارد کنید (`T<N>` یک قرارداد نام‌گذاری کاربری برای تفکیک ترم‌هاست). یادداشت در `30 Areas/University/Terms/T4.md` با `status: active` ساخته می‌شود.
2. **ساخت درس (`Course`):** داخل یادداشت ترم `T4` روی **New Course** کلیک کنید. پلاگین نام پایهٔ واقعی یادداشت ترم (`basename`) را بدون هیچ تبدیلی کپی می‌کند و عنوان مودال را خودکار با `T4 - ` شروع می‌نماید؛ با تایپ `Algorithms`، فایل `30 Areas/University/Courses/T4 - Algorithms.md` ساخته می‌شود (الگوی `T<N> - <Title>.md` قرارداد کاربری است) و فیلد `term` خودکار به `[[30 Areas/University/Terms/T4]]` تنظیم می‌گردد.
3. **ساخت جلسه (`Session`):**
   - از داخل یادداشت درس `T4 - Algorithms` روی **New Session** بزنید. اگر از جای دیگری اجرا کنید، **Course Picker** باز می‌شود و با تابع `searchKey` هم روی نام درس و هم روی `aliases` به‌صورت دوزبانه جست‌وجو می‌کند (اعداد فارسی/عربی `۰-۹` و `٠-٩` به انگلیسی تبدیل، حروف `ي`/`ك`/`ة` به `ی`/`ک`/`ه` یکسان‌سازی و نیم‌فاصله‌ها نرمال می‌شوند).
   - شمارهٔ جلسه (`session_no`) به‌صورت خودکار برابر `max + 1` جلسات همان درس محاسبه و عنوان پیش‌فرض `T4 - Algorithms - Session 01` (`<Course> - Session 01`) پیشنهاد می‌شود و `course` به `[[30 Areas/University/Courses/T4 - Algorithms]]` متصل می‌گردد.
4. **ساخت تمرین (`Exercise`) از داخل جلسه:** در حالی که یادداشت جلسه (`T4 - Algorithms - Session 01`) باز است، میانبر `Mod+Alt+E` را بزنید یا از پالت فرمان `Command Palette → New Exercise` را اجرا کنید (قالب `10 Session.md` بلوک `ivium-create` ندارد و درون یادداشت جلسه دکمهٔ `New Exercise` نیست). با واردکردن `QuickSort Pivot`، پلاگین خودکار فایل `40 Knowledge/EX - QuickSort Pivot.md` را می‌سازد و در `related` آن، **هم ویکی‌لینک جلسه و هم ویکی‌لینک درس** را هم‌زمان تزریق می‌کند:
   ```yaml
   related:
     - "[[30 Areas/University/Sessions/T4 - Algorithms - Session 01]]"
     - "[[30 Areas/University/Courses/T4 - Algorithms]]"
   ```
5. **استخراج نکته (`Knowledge`) از داخل تمرین:** وقتی داخل همان تمرین فرمان `New Knowledge` را اجرا کنید، پلاگین خود تمرین به‌همراه تمام `Course`ها و `Session`های موجود در `related` آن تمرین را خودکار به `related` یادداشت دانش جدید منتقل می‌کند.
6. **مرور هوشمند:** برای تمرین‌های نیازمند مرور، `status` را روی `review` بگذارید (`todo` | `review` | `solved`) یا تگ `#mistake` / `#exam` بزنید. در نمای `Related Exercises` (`Entity-Context.base`)، فرمول زیر اولویت نمایش را تعیین می‌کند و تمرین‌های بحرانی (`0`) را به بالای جدول می‌آورد:
   ```text
   if(file.hasTag("mistake") || file.hasTag("exam") || note.status == "review", 0, 1)
   ```

### سناریوی ۲: ثبت روزانه و برش وب (`Web Clipper`)

1. **کلیپ از مرورگر:** با پروفایل `OBSIVIUM Inbox` (`web-clipper-inbox.json`) یک صفحه را ذخیره کنید. فایل در `00 Inbox/` با عنوان کوتاه‌شده تا `60` کاراکتر (تبدیل `C#` به `C Sharp`، گارد نام‌های رزروشدهٔ ویندوز و پاک‌سازی surrogate ایموجی) و با ویژگی‌های `type: source`، `source_type: article`، `status: to-read`، `url` و `date` ذخیره می‌شود؛ اما `date_shamsi` در لحظهٔ کلیپ خالی (`""`) می‌ماند.
2. **تکمیل و انتقال با `Expand Note` (`Mod+Alt+X`):** روی برش وب `Expand Note` را بزنید و `Source — 50 Library` را انتخاب کنید. چون نام فایل برش وب الگوی زمانی ندارد، نام مقاله حفظ می‌شود، `date_shamsi` پُر می‌گردد، سرفصل‌های `## Summary` و `## Key Notes` اضافه می‌شوند و یادداشت به `50 Library/` منتقل می‌شود. پیش از انتقال مطمئن شوید `url` تکراری در کتابخانه وجود نداشته باشد و در صورت نیاز `source_type` را از میان `article | book | video | paper | doc | podcast | tool` و `status` را از میان `to-read | reading | read | archived` اصلاح کنید.
3. **ثبت روزانه و تکمیل ساعت ISO (`Ctrl+Alt+D` و `Fill Dual Dates`):**
   - کلید `Mod+Alt+D` (`Open Today's Daily Note`) یادداشت `10 Daily/YYYY-MM-DD.md` را از `07 Daily.md` می‌سازد و `date_shamsi` را هم در ویژگی‌ها و هم در `aliases` می‌افزاید (یادداشت‌های روزانه عمداً فاقد فیلد `related` هستند).
   - هنگام اجرای `Fill Dual Dates in Active Note` روی یادداشت‌های دیگر، اگر `date` دارای برچسب زمانی همراه با ساعت (مانند `2026-12-14T09:30:00+03:30`) باشد، پلاگین مقدار کامل ساعت ISO را در `date` حفظ می‌کند (`preservedDateValue`) و فقط `date_shamsi` را هم‌گام می‌سازد (افزودن تاریخ شمسی به `aliases` در این فرمان تنها برای یادداشت‌های روزانه انجام می‌شود).

### سناریوی ۳: نوشتن دوزبانه (فارسی/انگلیسی) و مطالعهٔ PDF

1. **Auto-BiDi هوشمند و جداسازی LTR:** افزونهٔ `obsivium` در حالت ویرایش (خطوط قابل‌مشاهده) و نمای خواندن، پس از حذف نشانگرها و توکن‌های غیرمتنی، ابتدا جهت **اولین کاراکتر قوی** را بررسی می‌کند: اگر اولین کاراکتر قوی RTL باشد خط بلافاصله راست‌به‌چپ (`ivium-bidi-rtl`) می‌شود (حتی اگر تعداد حروف لاتین بیشتر باشد)، و تنها وقتی اولین کاراکتر قوی LTR باشد با شمارش حروف (`rtlCount >= ltrCount`) تصمیم می‌گیرد. نشانگر صریح RLM (`\u200F`) یا LRM (`\u200E`) بعد از پیشوند Markdown همیشه اولویت دارد و بلوک‌های لیست هم‌جوار نیز یکپارچه ارزیابی می‌شوند تا در لیست‌های غالب RTL، آیتم‌های دوزبانهٔ دارای حروف فارسی/عربی هم‌جهت بمانند. هم‌زمان `ivium-rtl.css` بلوک‌های کد، فرمول‌های خطی و بلوکی (`$<expr>$` و `$$<math>$$`)، فرانت‌متر و جدول‌های Bases را اکیداً چپ‌به‌راست نگه می‌دارد؛ هدر Callout در نمای خواندن (`.callout-title`) و در Live Preview (خط `> [!type]` با `.HyperMD-callout:not(.ivium-bidi-rtl)`) چپ‌به‌راست می‌ماند، در حالی که خطوط بدنهٔ فارسی Callout در Live Preview با فعال‌بودن پلاگین `obsivium` برچسب `.ivium-bidi-rtl` می‌گیرند و راست‌به‌چپ رندر می‌شوند (برای اجبار LTR یا RTL روی کل یک یادداشت می‌توانید به‌ترتیب `cssclasses: [ivium-ltr]` یا `cssclasses: [ivium-rtl]` اضافه کنید؛ جداسازی سخت LTR بلوک‌های فنی، هدر Callout و نشانگر صریح LRM همچنان حفظ می‌شود).
2. **چه زمانی `Insert RLM` بزنیم؟** وقتی خطی فارسی است اما با کلمهٔ انگلیسی، اصطلاح فنی یا لینک آغاز می‌شود و چپ‌چین می‌افتد، مثل:
   - قبل: `- API کاراکتر RLM را دقیقاً بعد از پیشوند خط تیره می‌گذارد`
   - با اجرای **`Insert RLM`** (`obsivium:insert-rlm`)، کاراکتر `\u200F` دقیقاً **بعد از** پیشوند Markdown (شامل `> ` حتی تو در تو، `# ` تا `###### `، `- `، `* `، `+ `، `1. `، `1) `، چک‌باکس `- [ ] ` / `[x]` و چک‌باکس escapeشدهٔ `\[ \]` / `\[x\]`) درج می‌شود تا خط راست‌چین شود و ساختار لیست خراب نگردد. اجرای دوباره آن را حذف می‌کند (Toggle) و خطوط خالی، فرانت‌متر، بلوک کد، `$$`، هدر Callout (`> [!type]`) و خطوط افقی (`---`، `***`، `___`) را دست‌نخورده می‌گذارد.
3. **ارجاع خودکار صفحهٔ PDF زیر `## Notes`:** اگر یادداشتی با `type: pdf-extract` در حالت ویرایش (`source` / Live Preview) باز باشد و مکان‌نما زیر هدینگی به شکل `## [[90 Attachments/PDFs/Book.pdf#page=12|صفحه 12]]` منطبق با `source_pdf` قرار داشته باشد، با اجرای `New Knowledge` سطر `Source: [[90 Attachments/PDFs/Book.pdf#page=12|صفحه 12]]` خودکار زیر `## Notes` یادداشت جدید درج می‌شود (در بازه‌های چندصفحه‌ای مثل `صفحات 1 تا 5` یا `pages 1-5` عمداً درج نمی‌شود).

---

## بخش ۴: مرجع فشردهٔ فرمان‌ها، میانبرها، موبایل و داشبوردها

### فهرست کامل فرمان‌های پلاگین‌های `obsivium` و `ivium-dates`

| شناسهٔ فرمان | نام در Command Palette | عملکرد و پوشهٔ مقصد |
| :--- | :--- | :--- |
| `obsivium:create-note` | `New Knowledge` | ساخت یادداشت دانش در `40 Knowledge/` |
| `obsivium:create-topic` | `New Topic` | ساخت موضوع در `40 Knowledge/` |
| `obsivium:create-exercise` | `New Exercise` | ساخت تمرین با پیشوند `EX - ` در `40 Knowledge/` (میانبر پیش‌فرض: `Mod+Alt+E`) |
| `obsivium:create-source` | `New Source` | ساخت منبع در `50 Library/` |
| `obsivium:create-project` | `New Project` | ساخت پروژه در `20 Projects/` |
| `obsivium:create-area` | `New Area` | ساخت حوزه در `30 Areas/` |
| `obsivium:create-term` | `New Term` | ساخت ترم در `30 Areas/University/Terms/` |
| `obsivium:create-course` | `New Course` | ساخت درس در `30 Areas/University/Courses/` |
| `obsivium:create-session` | `New Session` | ساخت جلسه در `30 Areas/University/Sessions/` با شماره‌گذاری خودکار |
| `obsivium:stream-capture` | `Quick Capture` | ایجاد فایل زمانی در `00 Inbox/` (آیکون ریبون `zap`) |
| `obsivium:expand-note` | `Expand Note` | ارتقا، تکمیل فیلدها/بخش‌ها و انتقال یادداشت‌های اینباکس یا بدون نوع |
| `obsivium:resume-work` | `Resume Last Note` | بازکردن آخرین یادداشت کاری خارج از اینباکس و سیستم (`obsivium.lastPath.v1`) |
| `obsivium:show-properties` | `Show Properties` | بازکردن پنل هسته‌ای `file-properties` در سایدبار راست |
| `obsivium:insert-rlm` | `Insert RLM` | درج یا حذف `\u200F` پس از پیشوند خط در ویرایشگر |
| `obsivium:extract-pdf-md` | `Extract PDF Text` | **فقط دسکتاپ** و تنها در صورت وجود `scripts/pdf_to_md.py`؛ همچنین در منوی راست‌کلیک `.pdf` |
| `obsivium:apply-triage-plan` | `Obsivium: Apply Triage Plan` (`manifest.json`: `"name": "Obsivium"`) | **فقط دسکتاپ**؛ اجرای امن `../_triage/triage_plan.json` (`version: 1`؛ فقط `move` / `move_link` / `defer`) با بررسی fail-closed `alwaysUpdateLinks !== true`، `source_sha256` بایت خام، `source_busy`، گارد مسیرهای محافظت‌شده (شامل `00 Home.md`، `10 Daily/`، `50 Library/PDF Extracts/`، `90 Attachments/`، `99 System/`، `.obsidian/`، `.stfolder/`، `.stversions/`، `.git/`، `.trash/` و ریشهٔ والت `""`)، اعتبارسنجی سخت‌گیرانهٔ فرانت‌متر (`TRIAGE_ALLOWED_TYPES`، enumهای بسته، رد `status` نامعتبر ارثی در تغییر `type`، تاریخ‌های دقیق و هم‌خوانی میلادی↔شمسی، رد `frontmatter: null` صریح، رد `triage_status` نامعتبر، رد اعضای غیررشته‌ای لیست‌های `related`/`aliases`/`tags` و رد `U+064B–U+0654` در `related`) و رد `U+064B–U+0654` در نام یا پوشهٔ مقصد (`invalid_target_name` با حفظ `\u200C`)؛ ثبت `requested_target` هنگام بازنویسی با `safeTitle`، ادغام فرانت‌متر (حذف `#` آغازین `tags`، حفظ `date`/`date_shamsi` و بدنه/`# H1`)، گزارش UTF-8 بدون BOM در `../_triage/triage_report_<YYYYMMDD-HHMMSS>.json` (`-2`/`-3` در تعارض) و بایگانی به `triage_plan_applied_<YYYYMMDD-HHMMSS>.json` (`-2`/`-3` در تعارض) **فقط** در صورت `applied > 0` |
| `ivium-dates:open-dual-daily` | `Open Today's Daily Note` | بازکردن/ساخت یادداشت روزانه در `10 Daily/` و افزودن `date_shamsi` به `aliases` (آیکون `calendar-days`) |
| `ivium-dates:fill-dual-date` | `Fill Dual Dates in Active Note` | تنظیم `date_shamsi`؛ ساعت ISO داخل `date` حفظ می‌شود و `aliases` شمسی فقط برای روزانه‌ها افزوده می‌گردد |

> [!TIP]
> در بلوک‌های `ivium-create` توکن‌های `knowledge` (`note`)، `topic`، `exercise`، `source`، `project`، `area`، `term`، `course`، `session`، `stream`، `expand`، `resume` و `properties` به دکمه‌های لمسی تبدیل می‌شوند.

### میانبرهای صفحه‌کلید (`hotkeys.json`) و نوار ابزار موبایل (`app.json`)

| میانبر (`Mod` = `Ctrl` / `Cmd`) | فرمان | جایگاه در موبایل (`app.json`) |
| :--- | :--- | :--- |
| `Mod + Shift + Space` | `obsivium:stream-capture` | اکشن کشیدن به پایین (`mobilePullAction`) |
| `Mod + Alt + X` | `obsivium:expand-note` | آیکون ۱ نوار ابزار موبایل |
| `Mod + Alt + F` | `omnisearch:show-modal` *(نیازمند نصب و فعال‌سازی جداگانهٔ **Omnisearch**؛ فایل‌های اجرایی آن در `obsivium.zip` نیست)* | آیکون ۲ نوار ابزار موبایل *(نیازمند **Omnisearch**)* |
| `Mod + M` | `file-explorer:move-file` | آیکون ۳ نوار ابزار موبایل |
| `Mod + Alt + D` | `ivium-dates:open-dual-daily` | آیکون ریبون `calendar-days` / پالت فرمان |
| `Mod + Alt + T` | `templates:insert-template` | درج قالب از `99 System/Templates` |
| `Mod + Alt + E` | `obsivium:create-exercise` | میانبر پیش‌فرض ثبت‌شده در `obsivium/main.js` |

ترتیب دقیق ۷ ابزار نوار ابزار موبایل (`mobileToolbarCommands`): `obsivium:expand-note`، `omnisearch:show-modal` *(آیکون دوم؛ نیازمند نصب و فعال‌سازی جداگانهٔ **Omnisearch** زیرا فایل‌های اجرایی آن در `obsivium.zip` بسته‌بندی نشده است)*، `file-explorer:move-file`، `editor:attach-file`، `command-palette:open`، `editor:undo` و `editor:redo`.

### داشبوردها و نماهای `.base`

همهٔ نماهای `.base` پرونده‌های `99 System/` و یادداشت‌های `type: pdf-extract` (و به‌جز `Inbox Queue`، پوشهٔ `00 Inbox/` را نیز) فیلتر می‌کنند:

| فایل داشبورد / `.base` | نماهای داخلی و کاربرد |
| :--- | :--- |
| `00 Home.md` + `Home.base` | `Active Projects`، `Active Areas` (به‌جز دانشگاه)، `Inbox Queue` |
| `Dashboards/University.md` + `University.base` | `Active Courses`، `Terms`، `Unsolved Exercises` (متصل به درس)، `Recent Sessions` |
| `Dashboards/Projects.md` + `Projects.base` | تفکیک پروژه‌ها به `Active`، `Done` و `Archived` |
| `Dashboards/Knowledge.md` + `Knowledge.base` | `Topics`، `Recent Notes`، `Exercises to Review`، `Orphan Notes` (بدون `related`) |
| `Dashboards/Library.md` + `Library.base` | `Reading Queue` (`to-read` / `reading`)، `All Sources`، `By Type` (`source_type`) |
| `Entity-Context.base` | نماهای زمینه‌ای داخل `Topic`, `Project`, `Area`, `Course` + مرتب‌سازی `Related Exercises` با `review_priority` |
| `University-Context.base` | `Term Courses` در `Term` و `Course Sessions` به ترتیب `session_no` در `Course` |

---

## بخش ۵: قوانین سیستم و جدول عیب‌یابی فوری

### قواعد نام‌گذاری، لینک‌دهی و مسیرهای محافظت‌شده

- **۷ مرحلهٔ پاک‌سازی نام فایل (`safeTitle`):** (۱) تبدیل `C#` به `C Sharp` (در حالی که `C++` سالم و بدون تغییر می‌ماند)؛ (۲) حذف `\u200E`/`\u200F` با **حفظ نیم‌فاصلهٔ فارسی (`\u200C`)**؛ (۳) جایگزینی `< > : " / \ | ? * # ^ [ ]` و کاراکترهای کنترلی با فاصله؛ (۴) ادغام فاصله‌ها و حذف نقطه/فاصله از ابتدا و انتها؛ (۵) رد رشتهٔ خالی یا صرفاً نیم‌فاصله؛ (۶) پیشوندگذاری `_` برای نام‌های رزروشدهٔ ویندوز (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9/¹²³`, `LPT1..9/¹²³`)؛ (۷) برش در مرز کدپوینت تا سقف **`180` بایت UTF-8** شامل `.md` و شمارندهٔ یکتاسازی (` 2`, ` 3`).
- **قواعد لینک (`toVaultWikilink` و `resolveLinkFile`):** تنظیمات پیش‌فرض والت `"useMarkdownLinks": false` است (`[[Wikilinks]]` استاندارد)، اما `obsivium/main.js` برای خواندن/تطبیق لینک‌ها (در `related` و ارجاع صفحهٔ PDF) از تجزیهٔ لینک Markdown (`[label](path)`) نیز به‌عنوان fallback پشتیبانی می‌کند (با نادیده‌گرفتن schemeهای خارجی و لنگرهای خالی). لینک‌های خودکار مسیر کامل در والت بدون `.md` هستند (`[[30 Areas/University/Courses/T4 - Algorithms]]`)؛ تنها استثنا فایل‌هایی است که `basename` خودشان به `.md` ختم شود (`note.md.md`) که در این حالت کل مسیر همراه با `.md.md` ثبت می‌شود (`[[40 Knowledge/note.md.md]]`) تا اشتباه گرفته نشود. لینک‌های نسبی صریح (`./` یا `../Courses/T4 - Algorithms`) نسبت به پوشهٔ فایل مبدأ و لینک‌های کوتاه نام‌تنها فقط در صورت یکتابودن نام فایل در کل والت حل می‌شوند.
- **مسیرها و `type`های محافظت‌شده:** `00 Home.md`، `99 System/`، `10 Daily/`، `50 Library/PDF Extracts/` و انواع `daily`، `pdf-extract`، `hub` و `guide` با `Expand Note` تغییر نمی‌کنند و داشبوردها خودکار در نمای خواندن باز می‌شوند.

### جدول عیب‌یابی فوری خطاهای پلاگین‌ها (`Notice` / `throw`)

| پیام خطا / هشدار واقعی | علت دقیق | راه‌حل فوری |
| :--- | :--- | :--- |
| `Please enter a valid note title.` | عنوان ورودی خالی است یا فقط کاراکتر ممنوع/نیم‌فاصله دارد | عنوان معنادار با حداقل یک حرف یا عدد وارد کنید |
| `Open a Markdown note first.` | فایل فعالی باز نیست یا پسوند `.md` ندارد | یک یادداشت Markdown باز کنید |
| `Home, daily, extracted PDF, and system files cannot be expanded.` / `Notes of type "<type>" cannot be expanded.` | اجرای `Expand Note` روی فایل یا `type` محافظت‌شده (`daily`, `pdf-extract`, `hub`, `guide`) | فقط یادداشت‌های `00 Inbox/` یا یادداشت‌های عادی را ارتقا دهید |
| `Unknown note type "<rawType>".` / `Note has an unsupported type.` / `Unknown entity kind: <kind>` | مقدار `type` غیررشته‌ای یا خارج از ۹ نوع مجاز است | مقدار `type` را اصلاح یا پاک کنید تا منوی انتخاب باز شود |
| `This note is already being expanded.` | اجرای تکراری هم‌زمان `Expand Note` روی یک فایل | تا پایان عملیات فعلی صبر کنید |
| `Note frontmatter YAML is invalid or unclosed.` / `Note frontmatter YAML is invalid.` / `Note frontmatter YAML must be a key-value mapping.` / `Note frontmatter is invalid.` | بلوک `---` بالای یادداشت بسته نشده یا ساختار YAML خراب است | در حالت Source بلوک `---` بالا را اصلاح کنید |
| `Could not read "<path>" reliably: <reason>` / `Could not parse frontmatter in "<path>": <reason>` | خطای خواندن فایل یا YAML خراب در خواندن سخت‌گیرانه | قفل همگام‌سازی و صحت YAML را بررسی کنید |
| `Template not found: <path>` / `Template frontmatter is invalid.` | فایل قالب در `99 System/Templates/` حذف یا خراب شده است | قالب اصلی را از مخزن بازگردانید |
| `Property "<fieldName>" has an unsupported structure.` / `Property "aliases" has an unsupported structure.` | هر دو پلاگین رشته (`string`) و عدد متناهی (`finite number`) را می‌پذیرند؛ شیء (object)، مقدار بولین (`true`/`false`)، عدد نامتناهی یا عناصر نامعتبر داخل لیست (شیء، بولین، زیرلیست، `null`) در `aliases` یا `related` علت خطاست | مقدار فیلد و اعضای آن را در YAML به رشته‌های متنی (یا عدد متناهی) داخل فهرست `[]` اصلاح کنید |
| `Invalid "date" property; expected YYYY-MM-DD.` / `Set "date" to a valid YYYY-MM-DD value first.` / `Gregorian date must be valid YYYY-MM-DD.` | فیلد `date` مقدار غیرISO دارد یا در یادداشت عادی خالی است | تاریخ را به فرمت `YYYY-MM-DD` بنویسید |
| `Could not find a unique filename at destination.` / `Creation failed: <reason>` | نام یکتا در مقصد یافت نشد یا ساخت یادداشت شکست خورد | نام کوتاه‌تر بدهید و دسترسی پوشه را بررسی کنید |
| `No courses found in 30 Areas/University/Courses; create a course first.` | هنوز هیچ یادداشت `type: course` در پوشهٔ درس‌ها نیست | ابتدا یک درس با `New Course` بسازید |
| `Session contains multiple distinct valid course links; keep only one course link before expanding.` | فیلد `course` جلسه بیش از یک لینک درس معتبر دارد | فقط یک لینک درس در `course` نگه دارید |
| `Selected course is invalid.` / `Course not found: <path>` / `Note is no longer a course: <path>` | درس انتخاب‌شده جابه‌جا شده یا `type` آن تغییر یافته است | یادداشت درس را بررسی و فرمان را تکرار کنید |
| `Note was moved or became protected concurrently; please run Expand Note again.` (و خطاهای هم‌زمانی `type`/`course`/`date`/`session_no`) | همگام‌سازی یا ویرایش دیگری هم‌زمان فایل را تغییر داده است | پس از پایان همگام‌سازی دوباره اجرا کنید |
| `Expanded and moved to <finalPath>.` / `Note expanded with missing template sections.` / `Note expanded (already up to date).` | پیام‌های موفقیت `Expand Note` (انتقال، افزودن بخش‌های قالب، یا به‌روزبودن قبلی یادداشت) | نیاز به اقدام خاصی نیست |
| `Expanded note updated, but moving file to <finalPath> failed: <reason>` (یا `restored original note content` / `kept modified content because the note changed concurrently` / `rollback also failed`) | فراخوانی `renameFile()` برای انتقال فایل به پوشهٔ مقصد با خطا مواجه شده است | قفل فایل را آزاد کنید؛ بازگردانی متن اولیه در یادداشت‌های بدون `type` قبلی **مشروط** است (فقط اگر مسیر اصلی و متن بسط‌داده‌شده تغییری نکرده باشند انجام می‌شود و می‌تواند نادیده گرفته شود یا خطا دهد — همیشه متن `Notice` را بررسی کنید) |
| `No recent work note is recorded yet; open a note first.` / `Could not save last note location.` / `Note saved: <path>` | هنوز یادداشت کاری باز نشده، ذخیره در `localStorage` ناموفق بوده یا برگه باز نشده است | یک یادداشت کاری خارج از اینباکس باز کنید |
| `Right sidebar is unavailable; open Properties manually.` / `Enable the core Properties view plugin in Obsidian settings.` | پنل Properties یا سایدبار راست در دسترس نیست | افزونهٔ هسته‌ای Properties را در تنظیمات روشن کنید |
| `PDF extraction is only supported on Obsidian Desktop.` / `Only PDF files can be extracted.` / `No PDF files found in this vault.` / `Vault disk path is unavailable.` | اجرا روی موبایل، فایل غیرPDF، نبود PDF در والت یا نبود مسیر دیسک | فقط روی دسکتاپ و با فایل‌های `.pdf` محلی اجرا کنید |
| `Extractor script scripts/pdf_to_md.py was not found in the repository root.` / `Python (python or py) was not found; install Python first.` | نبود `scripts/pdf_to_md.py` در والد والت یا نبود پایتون | پوشهٔ `scripts/` را کنار والت بگذارید و **Python 3.9+** را در `PATH` نصب کنید |
| `PDF extraction for "<name>" is already in progress.` / `Starting PDF extraction: <name>...` / `Extracting <name>: page <X> of <Y>...` / `PDF extraction completed for "<name>": <path>` (یا بدون مسیر خروجی) / `PDF extraction failed for "<name>": <reason>` | پیام‌های وضعیت پیشرفت، تکمیل، تداخل هم‌زمان یا خطای اسکریپت پایتون | تا پایان کار صبر کنید یا خروجی خطای پایتون را بررسی نمایید |
| `Applying triage plans is only supported on Obsidian Desktop.` / `Enable "Automatically update internal links" (alwaysUpdateLinks) before applying a triage plan.` / `A triage plan is already being applied.` | اجرا روی موبایل، خاموش/نامشخص‌بودن `alwaysUpdateLinks` (`alwaysUpdateLinks !== true`) یا اجرای هم‌زمان فرمان `Obsivium: Apply Triage Plan` (`manifest.json`: `"name": "Obsivium"`) | روی دسکتاپ اجرا کنید، گزینهٔ `Automatically update internal links` را فعال نمایید و تا پایان اجرای فعلی صبر کنید |
| `Triage plan not found at ../_triage/triage_plan.json.` / `Could not read triage plan: <reason>` / `Invalid JSON in ../_triage/triage_plan.json.` / `Unsupported triage plan version; expected version 1.` / `Triage plan contains no operations.` / `Vault binary reader (readBinary) is unavailable.` | نبود یا خطای خواندن فایل برنامه، خطای JSON (BOM اختیاری پشتیبانی می‌شود)، نسخهٔ نامعتبر، لیست خالی عملیات یا نبود `readBinary` | فایل `../_triage/triage_plan.json` را با `version: 1` و `operations` غیرخالی اصلاح کنید؛ در این خطاها گزارشی ساخته و فایل بایگانی نمی‌شود |
| `Applied triage operations, but archiving triage_plan.json failed: <reason>` / `Failed to write triage report: <reason>` / `Could not find a unique triage output filename.` / `Applied: <N> \| Skipped: <N> \| Failed: <N>` | پیام پایان اجرا، خطای بایگانی یا نوشتن گزارش (`-2`/`-3` روی تعارض؛ گزارش با `wx` تا ۱۰۰ تلاش) | اگر بایگانی یا نوشتن گزارش شکست خورد دسترسی پوشهٔ `../_triage/` را بررسی کنید |
| `status: "applied"` — `reason`: `ok` / `deferred` | عملیات با موفقیت منتقل/لینک شد یا در `00 Inbox/` به حالت `triage_status: deferred` درآمد | در `applied > 0` فایل برنامه با پسوند `-2`/`-3` در صورت تعارض به `triage_plan_applied_<YYYYMMDD-HHMMSS>.json` بایگانی می‌شود |
| `status: "skipped"` — `reason`: `invalid_operation` / `unsupported_action` / `invalid_path` / `path_traversal` / `not_markdown` / `protected_path` / `source_outside_inbox` / `source_not_found` / `source_busy` / `target_inside_inbox` / `invalid_target_name` / `missing_target_folder` / `target_exists` / `invalid_sha256` / `sha256_mismatch` / `invalid_frontmatter` | فهرست کامل کدهای `reason` در رد عملیات: `protected_path` شامل `00 Home.md`، `10 Daily/`، `50 Library/PDF Extracts/`، `90 Attachments/`، `99 System/`، `.obsidian/`، `.stfolder/`، `.stversions/`، `.git/`، `.trash/` و ریشهٔ والت (`""`)؛ `source_busy` گارد `expandingFiles`؛ `invalid_target_name` نام خالی/صرفاً ZWNJ یا اعراب/همزهٔ ترکیبی `U+064B–U+0654` در **نام یا پوشهٔ مقصد**؛ `sha256_mismatch` تغییر بایت خام یا `mtime`/مسیر؛ `invalid_frontmatter` پچ غیرشیء یا `null` صریح، مقدار نامعتبر `type`/`status`/`source_type`/`triage_status`/`date`/`date_shamsi`، `status` ارثی نامعتبر در تغییر `type` یا `move`، عدم تطابق میلادی↔شمسی، عضو غیررشته‌ای/غیرآرایه‌ای در `related`/`aliases`/`tags` یا وجود `U+064B–U+0654` در `related`. (هنگام بازنویسی نام توسط `safeTitle` فیلد `requested_target` ثبت می‌شود.) | گزارش `../_triage/triage_report_<YYYYMMDD-HHMMSS>.json` را بررسی کنید؛ موارد مربوطه را اصلاح و در صورت `applied === 0` برنامه را دوباره اجرا کنید |
| `status: "failed"` — `reason`: `read_binary_failed: <reason>` یا خطای فرانت‌متر پیش از انتقال | خطای خواندن باینری یا ادغام فرانت‌متر قبل از تغییر نام | قفل فایل یا خطای YAML مبدأ را برطرف کنید (جزو `summary.failed` شمارش می‌شود) |
| `status: "failed_after_frontmatter"` (مقدار `status` جدا از `reason`) — `reason`: پیام خطای `renameFile` / `verify_target_missing` / `verify_source_still_exists` / `verify_source_missing` | ادغام فرانت‌متر انجام شده اما انتقال یا راستی‌آزمایی پس از انتقال شکست خورده است (جزو `summary.failed` همراه با `failed` شمارش می‌شود) | آن یادداشت را دستی در مبدأ و مقصد بررسی کنید |
| `Both Gregorian and Jalali dates are set in note properties.` (`ivium-dates`) | پیام موفقیت `Fill Dual Dates in Active Note` | تاریخ‌های میلادی و شمسی در ویژگی‌ها ثبت شده‌اند |
| `Daily notes path setting must be a string.` / `Daily notes path must be a valid relative path inside the vault.` / `Could not read Daily notes configuration.` / `Daily notes configuration is invalid.` / `Daily folder path points to a file instead of a directory.` / `Daily note target path is not a file.` (`ivium-dates` — با پیشوند `OBSIVIUM: `) | تنظیمات `daily-notes.json` خراب است یا مسیر پوشه/فایل روزانه نامعتبر است | تنظیمات `daily-notes.json` و ساختار پوشهٔ `10 Daily/` را اصلاح کنید |
| `Frontmatter date does not match the daily note filename.` (`ivium-dates`) | تاریخ `date` یادداشت روزانه با نام فایل `YYYY-MM-DD.md` متفاوت است | یکی از دو تاریخ را با دیگری هم‌تراز کنید |
| `Existing date_shamsi differs from date; keeping existing value untouched.` (`ivium-dates`) | در `Open Today's Daily Note` مقدار دستی `date_shamsi` با `date` نمی‌خواند | برای بازنویسی عمدی، `Fill Dual Dates in Active Note` را بزنید |
| `Date changed concurrently; please run again.` (`ivium-dates`) | تاریخ یادداشت حین پردازش تغییر کرده است | دستور را مجدداً اجرا کنید |
| `Daily notes filename format must be YYYY-MM-DD.` / `Configured Daily notes template was not found.` / `Daily template contains unsupported variables.` / `Daily template frontmatter is invalid.` | تنظیمات `daily-notes.json` یا قالب `07 Daily.md` تغییر کرده است | تنظیمات را روی `10 Daily`، `YYYY-MM-DD` و `99 System/Templates/07 Daily` نگه دارید |

---

## بخش ۶: ماژول‌های اختیاری (OCR پی‌دی‌اف، Syncthing و بکاپ)

### ۱. استخراج هوشمند PDF با `scripts/pdf_to_md.py`

برای PDFهای اسکن‌شده یا دارای متن معکوس فارسی، پوشه‌های هم‌ترازِ `obsivium/`، `scripts/` و فایل `.env` را در **یک پوشهٔ والد مشترک** نگه دارید.

> [!WARNING]
> - اسکریپت `scripts/pdf_to_md.py` نام پوشهٔ والت هم‌تراز را به‌صورت ثابت **`obsivium/`** در نظر می‌گیرد (`VAULT_ROOT = REPO_ROOT / "obsivium"`). اگر نام پوشهٔ والت زنده را تغییر دهید، خروجی‌های پیش‌فرض وارد والت شما نمی‌شوند و یک پوشهٔ جدید `obsivium/` ساخته می‌شود.
> - پس از اضافه‌کردن `scripts/pdf_to_md.py` در کنار والت، حتماً Obsidian را **Reload** کنید تا فرمان دسکتاپ `Extract PDF Text` هنگام بارگذاری اولیهٔ پلاگین (`onload`) ثبت شود.

پیش‌نیازها (**Python 3.9+**، `google-genai>=1.0.0` و `pypdf>=4.0.0`) را **از داخل همین پوشهٔ والد مشترک** (دارای `obsivium/`، `scripts/` و `.env`) نصب کنید:

```powershell
pip install -r .\scripts\requirements.txt
```

**اولویت انتخاب ارائه‌دهنده (`--provider` ← `PDF_API_PROVIDER` ← `auto`) و ایزوله‌سازی کلیدهای API (بدون fallback بین ارائه‌دهندگان):**

| سرویس انتخاب‌شده | شرط تشخیص | متغیر کلید انحصاری | تنظیم نمونه در `.env` |
| :--- | :--- | :--- | :--- |
| **Gemini رسمی / پراکسی بومی Gemini** | `--provider gemini` (با/بدون `--base-url` یا `GEMINI_BASE_URL`)، یا `auto` بدون `--base-url` / `PDF_API_BASE_URL` / `OPENAI_BASE_URL` | `GEMINI_API_KEY` | `GEMINI_API_KEY=<key>` و در صورت نیاز `GEMINI_BASE_URL=<url>` (مدل پیش‌فرض `gemini-2.5-flash`) |
| **OpenRouter** | هاست `openrouter.ai` یا `*.openrouter.ai` | `OPENROUTER_API_KEY` | `PDF_API_BASE_URL=https://openrouter.ai/api/v1` (مدل پیش‌فرض `google/gemini-2.5-flash`) |
| **OpenAI رسمی** | هاست `api.openai.com` | `OPENAI_API_KEY` | `PDF_API_BASE_URL=https://api.openai.com/v1` و `PDF_API_MODEL=gpt-4.1-mini` |
| **دروازهٔ OpenAI-compatible** | هر آدرس `http`/`https` دیگر | `PDF_API_KEY` | `--base-url` یا `PDF_API_BASE_URL` یا `OPENAI_BASE_URL` |

> [!CAUTION]
> در حالت پیش‌فرض `auto`، استفادهٔ تنها از `--base-url` باعث انتخاب حالت **OpenAI-compatible** می‌شود؛ بنابراین برای پراکسی‌های بومی Gemini حتماً `--provider gemini --base-url "<URL>"` بدهید یا متغیر `GEMINI_BASE_URL` را تنظیم کنید.

**جدول تمام فلگ‌های CLI (`scripts/pdf_to_md.py`):**

| فلگ / آرگومان | مقدار پیش‌فرض | توضیح و رفتار |
| :--- | :--- | :--- |
| `input_path` | `obsivium/90 Attachments/PDFs/` | مسیر یک PDF یا پوشهٔ PDFها (پوشه‌های `.git`, `.obsidian`, `.stfolder`, `.stversions`, `.trash` حذف می‌شوند) |
| `-o`, `--output-dir` | `obsivium/50 Library/PDF Extracts/` | پوشهٔ خروجی فایل‌های `.md` |
| `-m`, `--model` | `None` (`PDF_API_MODEL` > `GEMINI_MODEL` فقط برای `gemini` > پیش‌فرض هاست) | شناسهٔ مدل جایگزین (`GEMINI_MODEL` در حالت `openai` ایزوله است و خوانده نمی‌شود) |
| `--provider` | `auto` | اولویت تشخیص: `--provider` ← `PDF_API_PROVIDER` ← `auto` (در `auto`: وجود `--base-url` / `PDF_API_BASE_URL` / `OPENAI_BASE_URL` حالت `openai` را می‌گزیند، وگرنه `gemini`) |
| `--base-url` | `None` | آدرس پایه؛ در `auto` حالت `openai` را انتخاب می‌کند — برای پراکسی بومی Gemini همراه با `--provider gemini` یا با `GEMINI_BASE_URL` استفاده شود |
| `--timeout` | `180` (`180.0` ثانیه) | مهلت HTTP برای دروازه‌های OpenAI-compatible (باید بزرگ‌تر از `0` باشد) |
| `-c`, `--chunk-size` | `6` صفحه | تعداد صفحات هر دسته (قطعهٔ بالای `15 MB` در Gemini از Files API می‌رود و سپس حذف می‌گردد) |
| `-f`, `--force` | `False` | استخراج مجدد از صفحهٔ ۱؛ نسخهٔ قبلی دست‌نخورده در مسیر اصلی خود می‌ماند و خروجی جدید در `.ocr-*.tmp` آماده شده و تنها پس از استخراج کامل و معتبر جایگزین فایل اصلی می‌گردد |

**مثال‌های آمادهٔ اجرا:**

```powershell
# استخراج دسته‌ای صف پیش‌فرض و ادامهٔ خودکار فایل‌های partial
python .\scripts\pdf_to_md.py

# استخراج یک فایل با OpenRouter و دستهٔ کوچک‌تر
python .\scripts\pdf_to_md.py "obsivium\90 Attachments\PDFs\lecture-01.pdf" --provider openai --base-url "https://openrouter.ai/api/v1" --chunk-size 4

# بازنویسی اجباری از صفحهٔ ۱ با حفظ نسخهٔ قبلی تا تکمیل کامل
python .\scripts\pdf_to_md.py "obsivium\90 Attachments\PDFs\lecture-01.pdf" --force -m "gemini-2.5-pro"
```

**مکانیسم‌های ایمنی و جدول خطاهای کلیدی `scripts/pdf_to_md.py`:**
اسکریپت با `source_sha256` تغییر PDF، با `source_path_sha256` تفکیک PDFهای هم‌نام بیرون والت، با ایزوله‌سازی `GEMINI_MODEL` (فقط برای ارائه‌دهندهٔ `gemini`)، با رد آدرس‌های غیرامن `http://` غیرloopback (فقط `https://` یا loopback دقیق `localhost`/`127.0.0.1`/`::1` مجاز است) و با `_SameOriginAuthRedirectHandler` روی **لایهٔ HTTP سازگار با OpenAI (`urllib`)** — نه SDK بومی `google-genai` — مسدودکردن ریدایرکت بین‌دامنه‌ای کلید API را کنترل می‌کند؛ برای ذخیره‌سازی نیز فایل‌های موجود را به‌صورت اتمیک (`.ocr-*.tmp` + `os.replace()`) به‌روزرسانی و فایل‌های جدید را به‌صورت اتمیک از طریق hard link (`os.link`) منتشر می‌کند، و اگر فایل‌سیستم از hard link پشتیبانی نکند به‌جای انتشار اتمیک از ساخت مستقیمِ انحصاریِ بدون بازنویسی (`O_CREAT | O_EXCL` با مجوز `0o600` روی POSIX) استفاده می‌نماید:

| خطای اسکریپت | علت | راه‌حل |
| :--- | :--- | :--- |
| `source_sha256 mismatch` / تغییر `total_pages` | PDF مبدأ نسبت به خروجی قبلی تغییر کرده است | برای بازنویسی کامل `--force` بزنید |
| `Persisted extract body page coverage mismatch` | هدینگ‌های صفحه در فایل `partial` با `extracted_pages` پیوسته نیستند | ساختار هدینگ‌ها را اصلاح یا با `--force` بازتولید کنید |
| `Missing page markers` / `Duplicate` / `Incomplete` / `MAX_TOKENS` / `finish_reason=length` / سقف `15 MB` | خروجی قطعه بریده شده، حجم از `15 MB` گذشته یا نشانگر `[[PAGE:N]]` ناقص بوده است | مقدار `--chunk-size` را به `2` یا `3` کاهش دهید |
| `Failed to delete remote Gemini file <name>` (`RemoteCleanupError`) | فایل آپلودشدهٔ بالای `15 MB` از سرور گوگل پاک نشده است | اتصال را چک و فایل باقی‌مانده را در پنل Gemini پاک کنید |
| `Target file <dest> is not a pdf-extract owned by <source>` / `Multiple existing extracts match` | تعارض مالکیت، فایل غیراستخراجی یا وجود چند خروجی هم‌منبع | فایل‌های تکراری در `50 Library/PDF Extracts/` را بررسی کنید |
| `Source PDF <path> changed on disk before extraction started; aborting.` / `Source PDF <path> was modified or replaced on disk mid-run; aborting.` / `Target extract body changed externally on disk (<dest>); aborting without overwriting.` / `aborting --force without overwriting` | هم‌زمانی تغییر، جایگزینی یا حذف فایل PDF مبدأ یا `.md` مقصد روی دیسک توسط کاربر یا همگام‌سازی | همگام‌سازی را موقتاً متوقف و دستور را دوباره اجرا کنید |
| `Blocked cross-origin redirect from <url> to <newurl>` | سرور واسط هنگام ارسال کلید API قصد ریدایرکت به مبدأ دیگری را داشته است | `--base-url` یا `PDF_API_BASE_URL` را به آدرس مستقیم نهایی تنظیم کنید |
| `Error: <REQ_VAR> is not set` / `OpenAI-compatible base URL is not set` | کلید API سرویس انتخاب‌شده در `.env` خالی است یا Base URL ست نشده است | کلید انحصاری همان سرویس را طبق جدول بالا در `.env` بنویسید |
| `PDF is password-protected` / `PDF has 0 pages` | PDF رمزدار غیرخالی است یا صفحهٔ معتبری ندارد | ابتدا نسخهٔ بدون رمز PDF را تهیه کنید |
| `Unclosed YAML frontmatter` / `Tab indentation` (`InvalidFrontmatterError`) | فرانت‌متر فایل `.md` موجود آسیب دیده است | بالای فایل را با فاصلهٔ استاندارد اصلاح کنید |
| `pypdf is not installed` / `google-genai is not installed` | بسته‌های پیش‌نیاز پایتون در محیط فعال نصب نیستند | دستور `pip install -r .\scripts\requirements.txt` را اجرا کنید |

### ۲. همگام‌سازی Syncthing و بکاپ (`Backup-Vault.ps1` و `Setup-Windows.ps1`)

برای جزئیات کامل لایه‌های سه‌گانهٔ داده، [[Sync and Recovery]] را ببینید.

**الگوهای دقیق `obsivium/.stignore` (عیناً و بدون تغییر الگوها در Ignore Patterns ویندوز و Syncthing-Fork اندروید کپی کنید):**

```text
(?d)/.obsidian/workspace*.json
/.obsidian/community-plugins.json
/.obsidian/plugins/obsivium/data.json
(?d)/.obsidian/plugins/omnisearch/*.data
(?d)/.obsidian/plugins/omnisearch/cache/
/.obsidian/plugins/text-extractor/data.json
(?d).trash
.env
.env.*
(?d)*.tmp
(?d).trashed-*
(?d).DS_Store
(?d)Thumbs.db
(?d)desktop.ini
```

| الگو در `.stignore` | نقش حفاظتی | نکتهٔ موبایل و دسکتاپ |
| :--- | :--- | :--- |
| `(?d)/.obsidian/workspace*.json` و `/.obsidian/community-plugins.json` | جلوگیری از تداخل تب‌های باز و وضعیت فعال پلاگین‌ها بین دسکتاپ و موبایل | در اندروید `Obsivium` و `OBSIVIUM Dates` را روشن کنید |
| `/.obsidian/plugins/obsivium/data.json`، `(?d)/.obsidian/plugins/omnisearch/*.data`، `(?d)/.obsidian/plugins/omnisearch/cache/`، `/.obsidian/plugins/text-extractor/data.json` | داده‌ها و کش سنگین جست‌وجوی هر دستگاه | ایندکس‌ها به‌طور محلی در هر دستگاه ساخته می‌شوند |
| `(?d).trash`، `.env`، `.env.*`، `(?d)*.tmp`، `(?d).trashed-*` | حذف اسرار، زباله، فایل‌های موقت `.ocr-*.tmp` و فایل‌های حذف‌شدهٔ اندروید | فایل `.env` بیرون والت می‌ماند و فایل‌های موقت سینک نمی‌شوند |
| `(?d).DS_Store`، `(?d)Thumbs.db`، `(?d)desktop.ini` | متادیتای سیستم‌عامل | پیشوند `(?d)` اجازهٔ پاک‌سازی خودکار پوشهٔ خالی را می‌دهد |

> [!CAUTION]
> نشانگر `obsivium/.stfolder` را هرگز پاک نکنید، پوشه را روی **Send & Receive** با **File Versioning** فعال بگذارید و هم‌زمان دو ابزار همگام‌سازی را روی یک پوشه اجرا نکنید.

**پروتکل ۵ مرحله‌ای رفع `sync-conflict` بدون از دست دادن یادداشت:**
1. همگام‌سازی پوشه را در Syncthing متوقف (**Pause**) کنید، فایل‌های درگیر را در Obsidian ببندید و بکاپ فوری بگیرید (`powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\Backup-Vault.ps1" -VaultPath "<VaultPath>" -BackupDir "<BackupDir>"`؛ `-ExecutionPolicy Bypass` برای اجرای اسکریپت‌های محلیِ مورد اعتماد است).
2. تمام فایل‌های تعارض را بیابید: `Get-ChildItem -LiteralPath "<VaultPath>" -Recurse -Force -Filter "*sync-conflict*"`.
3. با `Compare-Object` نسخهٔ اصلی و فایل تعارض را مقایسه کنید (`Compare-Object (Get-Content "<main>.md") (Get-Content "<conflict>.md")`)؛ به‌خصوص به `date`، `date_shamsi`، `related` و در یادداشت‌های OCR به `extracted_pages` توجه کنید.
4. تغییرات هر دو نسخه را دستی در فایل اصلی ادغام کنید، از سلامت YAML مطمئن شوید و سپس فایل `*sync-conflict-*` را حذف کنید تا دوباره ایندکس یا سینک نشود.
5. همگام‌سازی را **Resume** کنید و مطمئن شوید وضعیت هر دو دستگاه `Up to Date` شده و تعارض تازه‌ای ایجاد نمی‌شود.

**بکاپ دستی، زمان‌بندی هفتگی و بررسی `.sha256` (`Backup-Vault.ps1`):**
اسکریپت بکاپ فایل‌های `.env`، `.env.*`، `.trash`، `.stversions`، `.smart-env`، `.stfolder*` و `*.tmp` را حذف کرده و `.stignore` و ۱۱ `.gitkeep` را حفظ می‌کند (در صورت انتخاب مسیر بکاپ داخل خود والت یا وجود پیوند `ReparsePoint` عمداً متوقف می‌شود؛ فلگ `-ExecutionPolicy Bypass` برای اجرای اسکریپت‌های محلیِ مورد اعتماد است):

```powershell
# بکاپ دستی بیرون از پوشهٔ والت
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\Backup-Vault.ps1" -VaultPath "<VaultPath>" -BackupDir "<BackupDir>"

# تایید یکپارچگی فایل بکاپ و استخراج برای بازیابی
$ZipPath = "<BackupDir>\OBSIVIUM-backup-YYYYMMDD-HHMMSS.zip"
$Expected = (Get-Content -LiteralPath "$ZipPath.sha256").Split(' ', [System.StringSplitOptions]::RemoveEmptyEntries)[0]
if ((Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash -ne $Expected) { throw "SHA-256 mismatch" }
Expand-Archive -LiteralPath $ZipPath -DestinationPath "<ExtractDir>\obsivium" -Force

# (اختیاری) الگوی تسک هفتگی ویندوز برای بکاپ خودکار جمعه‌ها ساعت 20:00
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"<RepoRoot>\Backup-Vault.ps1`" -VaultPath `"<VaultPath>`" -BackupDir `"<BackupDir>`""
Register-ScheduledTask -TaskName "OBSIVIUM-Weekly-Backup" -Action $Action -Trigger (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At 20:00)
```

**Rollback امن در `Setup-Windows.ps1`:**
هنگام نصب یا به‌روزرسانی `omnisearch` و `text-extractor`، نسخهٔ قبلی در `%TEMP%\obsivium-setup-<guid>\<pluginId>-backup\` کپی می‌شود؛ اگر Obsidian باز باشد و جایگزینی و بازگردانی هر دو با قفل فایل شکست بخورند، پوشهٔ بکاپ حذف نمی‌شود و مسیر دقیق آن در خروجی چاپ می‌گردد تا پس از بستن Obsidian فایل‌ها را دستی برگردانید.

**آزمون سلامت ۴ موردی پس از راه‌اندازی یا بازیابی:**
1. بازکردن `00 Home.md` و تأیید رندر شدن دکمه‌های `ivium-create` و جدول‌های `Home.base`.
2. فشردن `Mod+Shift+Space` و بررسی ساخت فایل در `00 Inbox/` با `date` و `date_shamsi`.
3. فشردن `Mod+Alt+D` و بررسی ساخت یا بازشدن `10 Daily/YYYY-MM-DD.md` با `date_shamsi` در `aliases`.
4. فشردن `Ctrl+Shift+I` روی دسکتاپ و تأیید نبودن خطای قرمز پلاگین در تب Console.
