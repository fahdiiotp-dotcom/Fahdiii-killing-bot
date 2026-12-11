# Railway پر FAHDII X MD چلانے کی ہدایات

## Railway Volume کیوں ضروری ہے؟

اس ایپ کے WhatsApp login credentials، pair sessions اور bot settings فائلوں میں محفوظ ہوتے ہیں۔ Railway کا عام container filesystem redeploy کے بعد مستقل storage نہیں ہے، اس لیے Railway میں اس سروس کے ساتھ ایک **Volume** منسلک کریں۔ اس source code میں data کی directory `RAILWAY_VOLUME_MOUNT_PATH` سے لی جاتی ہے؛ Volume attach ہونے کے بعد Railway اسے خود فراہم کرتا ہے۔

## Railway پر سیٹ اپ

1. اس repository کو GitHub پر push کریں اور Railway میں **New Project → Deploy from GitHub Repo** سے service بنائیں۔ Repository root میں `Dockerfile`، `package.json` اور `package-lock.json` رہنے دیں۔ Dockerfile خود بخود منتخب ہو جائے گا۔
2. Railway service کے **Volumes** میں ایک Volume بنائیں اور اس کا mount path بالکل `/data` رکھیں۔ App Volume کے بغیر Railway پر startup روک دے گی تاکہ pairing credentials عارضی filesystem میں محفوظ نہ ہوں۔
3. **Variables** میں `ADMIN_TOKEN` بنائیں۔ محفوظ token اپنے کمپیوٹر پر `openssl rand -hex 32` سے بنائیں، اسے صرف Railway Variables میں رکھیں؛ اسے GitHub یا source code میں نہ لکھیں۔ Admin panel کھولنے پر یہی token prompt میں درج کریں۔
4. Service کی deployment settings میں healthcheck path `/health` رکھیں۔ App خود Railway کے `PORT` پر `0.0.0.0` سے listen کرتی ہے۔
5. Replicas کی تعداد **1** رکھیں۔ Railway Volume ایک service کے لیے ہے اور یہ پروجیکٹ Baileys multi-file session files اور JSON settings استعمال کرتا ہے؛ ایک سے زیادہ replicas میں local auth state/JSON محفوظ طریقے سے مشترک نہیں ہوگی۔
6. Deploy ہونے کے بعد `https://<آپ کا-Railway-domain>/health` کھول کر `{ "status": "ok" }` چیک کریں۔ Dashboard `/` یا `/index.html` پر اور Admin Panel `/admin` پر ہے۔

## Storage migration

Bundled settings کی seed فائل `data-seed/fahdii_storage.json` ہے؛ یہ public web folder سے باہر ہے۔ پہلی بار Volume پر شروع ہوتے وقت اسے `/data/fahdii_storage.json` میں copy کیا جاتا ہے۔ آئندہ deployments موجودہ Volume فائل کو نہیں بدلیں گی۔ WhatsApp authentication فائلیں `/data/sessions/` میں محفوظ رہیں گی۔

**اہم:** Volume delete کرنے، detach کرنے یا reset کرنے سے sessions اور settings ضائع ہو سکتی ہیں۔ Railway Volume کا backup بنائیں، اور دستیاب backup کو دوسرے storage میں بھی محفوظ رکھیں۔ Volume mounted ہونے پر redeploy کے دوران معمولی downtime متوقع ہے۔

## تیزی اور runtime

- `npm ci --omit=dev` سے lockfile کے مطابق صرف production dependencies install ہوتی ہیں۔
- Node 22 استعمال ہوتا ہے؛ Baileys کے لیے Node 20 یا اس سے نیا runtime درکار ہے۔
- FFmpeg صرف sticker/media commands کے لیے image میں شامل ہے۔
- Data Volume میں ہی رہتا ہے؛ اسے static website کے ذریعے serve نہیں کیا جاتا۔ Admin API کے لیے `ADMIN_TOKEN` لازم ہے۔
- ابھی PostgreSQL درکار نہیں: single-instance استعمال میں یہ local session files کے لیے موزوں نہیں، جبکہ Railway Volume سادہ اور کم اضافی latency والا حل ہے۔ اگر بعد میں کئی replicas چلانے ہوں تو WhatsApp sessions کے لیے database/object-storage پر مبنی نئی architecture درکار ہوگی؛ صرف replicas بڑھانا محفوظ نہیں۔

## مقامی طور پر چلانا

```bash
npm ci
npm start
```

Local run پر default state `./data/` میں بنتی ہے۔ Admin API استعمال کرنے کے لیے `ADMIN_TOKEN` environment variable مقرر کریں۔

## نجی معلومات

`data-seed/fahdii_storage.json` میں اپ لوڈ کی گئی ابتدائی settings اور صارف identifiers ہیں۔ یہ اب ویب URL سے دستیاب نہیں، مگر GitHub repository public ہو تو source file پھر بھی دیکھی جا سکتی ہے؛ اس لیے repository **private** رکھیں، یا public repository میں push کرنے سے پہلے seed کو صاف/خالی کر کے ضروری initial settings Railway Volume میں الگ منتقل کریں۔
