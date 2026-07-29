# Road to Sub 2 — Bangsaen21

เว็บติดตามการฝึก Half Marathon ส่วนตัวสำหรับเป้าหมาย Bangsaen21 Sub-2 โดยใช้ React บน Vercel และ Supabase เป็นแหล่งข้อมูลหลัก พร้อมนำเข้าไฟล์กิจกรรมและ sync การวิ่งจาก Strava อัตโนมัติ

## Tech stack

- React 19 + TypeScript + Vite
- Tailwind CSS 4
- Supabase Auth — Magic Link
- Supabase PostgreSQL — profile, threshold history, check-in, Morning Readiness และ coach feedback
- Supabase Private Storage — ไฟล์ FIT/GPX/TCX และภาพหน้าจอ Garmin
- Vercel Functions + AI SDK — อ่านภาพเป็น structured data ผ่าน Vercel AI Gateway
- Vercel — production hosting
- Cloudflare — จัดการ DNS ของ custom subdomain

ข้อมูลการซ้อมไม่ถูกเก็บใน `localStorage` แอปใช้เพียง Supabase Auth session storage ขนาดเล็กตามกลไกของ SDK เท่านั้น เมื่อยังไม่ได้ตั้งค่า Supabase แอปจะทำงานเป็น Preview mode และข้อมูลจะหายเมื่อ refresh

## เริ่มใช้งานบนเครื่อง

```bash
npm install
cp .env.example .env.local
npx vercel dev
```

ใส่ค่าต่อไปนี้ใน `.env.local`

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=YOUR_SUPABASE_SERVICE_ROLE_KEY
READINESS_VISION_MODEL=google/gemini-2.5-flash
# ใช้เฉพาะ local นอก Vercel หากต้องการเรียก AI Gateway
AI_GATEWAY_API_KEY=YOUR_OPTIONAL_LOCAL_VERCEL_AI_GATEWAY_KEY

# ใช้ฝั่ง server เท่านั้น ห้ามขึ้นต้นด้วย VITE_
STRAVA_CLIENT_ID=YOUR_STRAVA_CLIENT_ID
STRAVA_CLIENT_SECRET=YOUR_STRAVA_CLIENT_SECRET
STRAVA_TOKEN_ENCRYPTION_KEY=YOUR_BASE64_ENCODED_32_BYTE_KEY
STRAVA_WEBHOOK_VERIFY_TOKEN=YOUR_RANDOM_WEBHOOK_VERIFY_TOKEN
STRAVA_WEBHOOK_SUBSCRIPTION_ID=YOUR_STRAVA_WEBHOOK_SUBSCRIPTION_ID
```

ค่า publishable/anon key เปิดเผยใน browser ได้เมื่อเปิด Row Level Security ตาม migration นี้ ห้ามนำ `service_role` key มาใส่ในตัวแปรที่ขึ้นต้นด้วย `VITE_`

ใช้ `npm run dev` ได้หากต้องการดูเฉพาะ frontend แต่ route `/api/readiness/parse` จะทำงานเมื่อรันผ่าน `vercel dev` หรือ deploy บน Vercel เท่านั้น บน Vercel ระบบจะใช้ `VERCEL_OIDC_TOKEN` ที่ platform ใส่ให้อัตโนมัติเพื่อเรียก AI Gateway จึงไม่ต้องตั้ง `AI_GATEWAY_API_KEY` เอง ส่วนการรัน local นอก Vercel จึงค่อยใส่ key นี้เป็น server-side secret และห้ามขึ้นต้นด้วย `VITE_`

## ตั้งค่า Supabase

1. สร้าง Supabase project
2. เปิด SQL Editor และรัน migration ตามลำดับ หรือใช้ Supabase CLI แล้วสั่ง `supabase db push`
   - รันไฟล์ทั้งหมดใน `supabase/migrations` ตามลำดับเลขท้ายชื่อไฟล์ ตั้งแต่ `001` ถึง `010`
3. ตรวจว่ามี private bucket ชื่อ `activity-files` และ `readiness-screenshots`
4. ใน Authentication > URL Configuration เพิ่ม:
   - Site URL: production URL บน Vercel
   - Redirect URLs: `http://localhost:5173/**` และ production/custom domain
5. เปิด Email provider สำหรับ Magic Link

Migration จะสร้าง:

- `athlete_profiles` — ค่าปัจจุบันและ preference วัน HYROX
- `threshold_snapshots` — ประวัติ Threshold แบบ append-only ผ่าน RPC
- `workout_checkins` — RPE, sleep, pain, เวลาและระยะจริง
- `weekly_plan_preferences` — วัน HYROX แยกตามสัปดาห์ เพื่อไม่เปลี่ยนความหมายของประวัติเดิม
- `activity_files` — metadata ของไฟล์ใน private storage
- `coach_ratings` — feedback เบาไป/พอดี/หนักไป
- `coach_recommendations` — รองรับการเก็บผล rule engine หรือ AI รุ่นถัดไป
- `readiness_imports` — metadata, สถานะ OCR และค่าดิบที่ AI อ่านจากภาพ
- `readiness_parse_events` — immutable attempt ledger สำหรับ lease และ rate limit ของ AI
- `daily_readiness` — ค่าที่ผู้ใช้ตรวจและยืนยันแล้ว รวม subjective check-in
- `strava_connections` — token Strava ที่เข้ารหัสและอ่านได้เฉพาะ server
- `strava_activities` — activity, laps, streams และสรุปผลที่นำเข้าแล้ว
- `strava_webhook_events` — event queue แบบ idempotent สำหรับ sync อัตโนมัติ
- RLS policies ให้แต่ละบัญชีเข้าถึงเฉพาะข้อมูลของตัวเอง และให้ RPC ฝั่งฐานข้อมูลเป็นผู้เปลี่ยนสถานะ/ledger ของ AI

## เชื่อม Strava

1. ในหน้า Strava API Application ตั้ง **Authorization Callback Domain** เป็น `run.kunchai.site` (ใส่เฉพาะ domain)
2. ใส่ตัวแปร `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_TOKEN_ENCRYPTION_KEY` และ `STRAVA_WEBHOOK_VERIFY_TOKEN` ใน Vercel Production
3. Deploy แอปก่อน เพื่อให้ callback `https://run.kunchai.site/api/strava/callback` และ webhook endpoint พร้อมใช้งาน
4. ลงทะเบียน webhook หนึ่งครั้ง:

   ```bash
   npm run strava:webhook
   ```

5. นำ subscription ID ที่คำสั่งแสดงไปตั้งเป็น `STRAVA_WEBHOOK_SUBSCRIPTION_ID` แล้ว deploy อีกครั้ง
6. เข้าหน้า Profile > Connections แล้วกด **Connect with Strava** จากนั้นระบบจะนำเข้าประวัติ 90 วันแบบแบ่ง batch และรับกิจกรรมใหม่ผ่าน webhook + Supabase Realtime

ระบบขอ scope `read,activity:read_all` เพื่ออ่านทั้งกิจกรรม public และ private โดย token ไม่ถูกส่งเข้า browser เมื่อมีทั้งไฟล์ FIT ที่อัปโหลดเองและกิจกรรม Strava รายการเดียวกัน ระบบจะเลือกข้อมูล FIT เป็นรายการหลักและไม่รวมระยะ/ภาระซ้ำ เมื่อ Threshold เปลี่ยน ระบบจะวิเคราะห์ snapshot ของกิจกรรม Strava เดิมใหม่ทั้งช่วงโดยไม่เรียกข้อมูล activity ซ้ำจาก Strava

Garmin Connect ยังไม่มี direct consumer API สำหรับเชื่อมด้วย key ส่วนตัวแบบทันที จึงใช้เส้นทาง Garmin Connect → Strava → แอปสำหรับ activity ก่อน ส่วน Training Readiness, HRV Status, Sleep และ Body Battery ยังนำเข้าผ่านภาพหรือแบบฟอร์ม Morning Readiness แยกต่างหาก

## Deploy บน Vercel

1. Import GitHub repository นี้ใน Vercel
2. Framework preset เลือก Vite
3. เพิ่ม Environment Variables ของ Supabase จาก `.env.example` และตั้ง `READINESS_VISION_MODEL` เป็น model ที่รองรับภาพ; production บน Vercel ใช้ OIDC กับ AI Gateway อัตโนมัติ
4. Deploy แล้วนำ production URL ไปเพิ่มใน Supabase Auth Redirect URLs
5. เพิ่ม custom subdomain ใน Vercel > Domains
6. ที่ Cloudflare สร้าง DNS record ชนิดและค่าเป้าหมายตามที่ Vercel แสดง โดยเริ่มจาก DNS only เพื่อให้การ verify ตรงไปตรงมา

## Data flow

```text
Browser
  ├─ Supabase Auth (Magic Link)
  ├─ PostgreSQL ผ่าน RLS
  ├─ Private Storage: user-id/activity-id.fit
  └─ Private Storage: user-id/date/readiness-image.webp

Vercel
  ├─ Static React application
  ├─ /api/readiness/parse
  │    ├─ ตรวจ Supabase JWT ของผู้ใช้
  │    ├─ ดาวน์โหลดภาพผ่าน private Storage + RLS
  │    └─ AI Gateway → structured values → readiness_imports
  └─ /api/strava/*
       ├─ OAuth + token refresh ฝั่ง server
       ├─ manual sync ย้อนหลัง 90 วัน
       └─ webhook → import/update/delete activity
```

Morning Readiness ทำงานเป็น 4 ขั้น: อัปโหลดภาพ → AI ถอดเฉพาะค่าที่มองเห็น → ผู้ใช้ตรวจแก้ → บันทึกค่าที่ยืนยันแล้ว จากนั้น local safety rules จึงค่อยให้คำแนะนำโดยดูคะแนนร่วมกับพลังงาน ความล้าขา ความเครียด อาการเจ็บและอาการป่วย ภาพรองรับ JPG/PNG/WebP ขนาดต้นฉบับไม่เกิน 8 MB และ browser จะย่อเป็น WebP เมื่อทำได้

ปฏิทินการฝึกยึด `Asia/Bangkok` เสมอ ไม่ขึ้นกับ timezone ของเครื่อง Session ID ประกอบด้วยวันที่จริงและชนิด workout เช่น `2026-07-22:easy` จึงเก็บเช็กอินคนละสัปดาห์แยกกัน และหน้าเว็บจะ rollover เป็นวันใหม่เมื่อข้ามเที่ยงคืนเวลาไทยหรือกลับมาโฟกัสแท็บ

เมื่อยืนยันข้อมูลของวันปัจจุบัน คำแนะนำจะเข้าไปเป็น decision layer ในหน้า Today และ Plan ทันที โดยไม่เขียนทับตารางฐานถาวร หากมี pain/illness หรือ readiness ต่ำ safety rule จะมีสิทธิ์เหนือ preference feedback

AI ไม่มีสิทธิ์แก้ตารางโดยตรง และค่า OCR ที่ยังไม่ยืนยันจะไม่ถูกนำไปใช้ ส่วน local coach เดิมยังเป็น deterministic safety rules + preference learning จึงยังทำงานได้แม้ AI อ่านภาพล้มเหลว การเปลี่ยนสถานะ OCR ใช้ database RPC พร้อม lease และจำกัดการเรียก AI ไม่เกิน 3 ครั้งต่อภาพ และ 12 ครั้งต่อบัญชีในช่วงเวลา 24 ชั่วโมง โดยผู้ใช้ยังยืนยันค่าที่กรอกเองได้จากทุกสถานะ ควรตั้ง spend limit ที่ AI Gateway เพิ่มอีกชั้นก่อนเปิดรับผู้ใช้ภายนอก

## ตรวจ build

```bash
npm test
npm run build
```
