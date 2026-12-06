# پراکسی CORS برای سرویس‌دهنده‌هایی که مرورگر را مسدود می‌کنند

بعضی سرویس‌ها (مثل cantrustai) فقط به سایت خودشان اجازهٔ درخواست از مرورگر می‌دهند، برای همین اپ خطای `Failed to fetch` می‌گیرد. این Worker درخواست را از طرف شما به سرویس می‌فرستد و اجازهٔ CORS را اضافه می‌کند.

## راه‌اندازی (رایگان، حدود ۵ دقیقه)
1. وارد dash.cloudflare.com شوید → Workers & Pages → Create → Create Worker.
2. یک نام بدهید (مثلاً `zirnevis-proxy`) و Deploy بزنید.
3. Edit code را بزنید، محتوای `cloudflare-worker.js` را جایگزین کنید و Deploy بزنید.
4. (اختیاری) در Settings → Variables:
   - `TARGET` = آدرس سرویس، مثلاً `https://api.cantrustai.xyz`
   - `ALLOW_ORIGIN` = آدرس اپ خودتان، مثلاً `https://hark.com` (تا بقیه نتوانند از پراکسی شما استفاده کنند)
5. در اپ، در «تنظیمات» برای آن پروفایل:
   - Base URL = `https://zirnevis-proxy.<نام‌کاربری>.workers.dev/v1`
   - کلید API همان کلید سرویس‌دهنده.

کلید شما در Worker ذخیره نمی‌شود؛ فقط همراه هر درخواست عبور می‌کند.
