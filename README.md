# Road to Sub 2 — Bangsaen21

เว็บติดตามการฝึก Half Marathon ส่วนตัวสำหรับเป้าหมาย Bangsaen21 Sub-2 โดยใช้ React บน Vercel และ Supabase เป็นแหล่งข้อมูลหลัก

## Tech stack

- React 19 + TypeScript + Vite
- Tailwind CSS 4
- Supabase Auth — Magic Link
- Supabase PostgreSQL — profile, threshold history, check-in และ coach feedback
- Supabase Private Storage — ไฟล์ FIT, GPX และ TCX
- Vercel — production hosting
- Cloudflare — จัดการ DNS ของ custom subdomain

ข้อมูลการซ้อมไม่ถูกเก็บใน `localStorage` แอปใช้เพียง Supabase Auth session storage ขนาดเล็กตามกลไกของ SDK เท่านั้น เมื่อยังไม่ได้ตั้งค่า Supabase แอปจะทำงานเป็น Preview mode และข้อมูลจะหายเมื่อ refresh

## เริ่มใช้งานบนเครื่อง

```bash
npm install
cp .env.example .env.local
npm run dev
```

ใส่ค่าต่อไปนี้ใน `.env.local`

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY
```

ค่า publishable/anon key เปิดเผยใน browser ได้เมื่อเปิด Row Level Security ตาม migration นี้ ห้ามนำ `service_role` key มาใส่ในตัวแปรที่ขึ้นต้นด้วย `VITE_`

## ตั้งค่า Supabase

1. สร้าง Supabase project
2. เปิด SQL Editor และรันไฟล์ `supabase/migrations/202607220001_initial_cloud_schema.sql` หรือใช้ Supabase CLI แล้วสั่ง `supabase db push`
3. ตรวจว่ามี private bucket ชื่อ `activity-files`
4. ใน Authentication > URL Configuration เพิ่ม:
   - Site URL: production URL บน Vercel
   - Redirect URLs: `http://localhost:5173/**` และ production/custom domain
5. เปิด Email provider สำหรับ Magic Link

Migration จะสร้าง:

- `athlete_profiles` — ค่าปัจจุบันและ preference วัน HYROX
- `threshold_snapshots` — ประวัติ Threshold แบบ append-only ผ่าน RPC
- `workout_checkins` — RPE, sleep, pain, เวลาและระยะจริง
- `activity_files` — metadata ของไฟล์ใน private storage
- `coach_ratings` — feedback เบาไป/พอดี/หนักไป
- `coach_recommendations` — รองรับการเก็บผล rule engine หรือ AI รุ่นถัดไป
- RLS policies ให้แต่ละบัญชีอ่านและแก้ไขได้เฉพาะข้อมูลของตัวเอง

## Deploy บน Vercel

1. Import GitHub repository นี้ใน Vercel
2. Framework preset เลือก Vite
3. เพิ่ม `VITE_SUPABASE_URL` และ `VITE_SUPABASE_ANON_KEY` ใน Environment Variables
4. Deploy แล้วนำ production URL ไปเพิ่มใน Supabase Auth Redirect URLs
5. เพิ่ม custom subdomain ใน Vercel > Domains
6. ที่ Cloudflare สร้าง CNAME ตาม target ที่ Vercel แสดง โดยเริ่มจาก DNS only เพื่อให้การ verify ตรงไปตรงมา

## Data flow

```text
Browser
  ├─ Supabase Auth (Magic Link)
  ├─ PostgreSQL ผ่าน RLS
  └─ Private Storage: user-id/activity-id.fit

Vercel
  └─ Static React application
```

Local coach ในรุ่นนี้ยังเป็น deterministic safety rules + preference learning จึงไม่มี AI key ฝังใน frontend หากเพิ่ม AI ภายหลัง ให้เรียกผ่าน Vercel Function และเก็บ secret เป็น server-only environment variable

## ตรวจ build

```bash
npm run build
```
