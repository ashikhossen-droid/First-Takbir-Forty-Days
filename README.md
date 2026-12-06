# First Takbir 40 Days (ফাস্ট তাকবির ৪০ ডেইজ)

আস-সুন্নাহ মুহাসাবা ও ৪০ দিনের তাকবীরে উলা ট্র্যাকিং ওয়েব অ্যাপ্লিকেশন।

## ফোল্ডার কাঠামো
- `backend/` — Python 3 HTTP REST API সার্ভার ও SQLite ডেটাবেজ (`server.py`, `db.py`, `backup_db.py`, `test_api.py`)
- `frontend/` — শিক্ষার্থী পোর্টাল (PWA, বাংলা ও ইংরেজি, ডার্ক মোড, ৪০ দিনের তাকবীরে উলা, ৪ মাসের ২৫টি দৈনিক আমল স্লাইড ও বক্স মোড, তাসবিহ কাউন্টার, কুরআন-আমপারা-নূরানী কায়দা, দোয়া অডিও, পিডিএফ ও কুইজ, প্রশ্নোত্তর ও লিডারবোর্ড)
- `admin-panel/` — অ্যাডমিন ও স্কলার প্যানেল (ব্যাচ অনুযায়ী শিক্ষার্থী সংখ্যা, প্রতিটি শিক্ষার্থীর চেকলিস্ট ও কারণ পরিদর্শন, পিডিএফ ও কুইজ ম্যানেজার, স্কলার যাচাইকৃত প্রশ্নোত্তর, নোটিশ ও CSV/প্রিন্ট রিপোর্ট)
- `cf-app/` — Cloudflare Workers + D1 প্রোডাকশন অ্যাপ ও স্ট্যাটিক অ্যাসেট সিঙ্ক (`src/worker.ts`, `src/seed.ts`, `src/utils.ts`)

## লাইভ প্রোডাকশন (Cloudflare Workers)
- **শিক্ষার্থী ওয়েবসাইট:** https://first-takbir-forty-days.first-takbir-app.workers.dev/
- **অ্যাডমিন প্যানেল:** https://first-takbir-forty-days.first-takbir-app.workers.dev/admin/
- **GitHub রিপোজিটরি:** https://github.com/ashikhossen-droid/First-Takbir-Forty-Days

## চালু করার নিয়ম
```bash
cd /home/don01/First-Takbir-Forty-Days
./start.sh
```
অথবা:
```bash
python3 /home/don01/First-Takbir-Forty-Days/backend/server.py 8000
```
- **শিক্ষার্থী ওয়েবসাইট:** `http://localhost:8000/`
- **অ্যাডমিন প্যানেল:** `http://localhost:8000/admin/`

### ডেমো অ্যাকাউন্ট
- **শিক্ষার্থী:** `01700000001` / পাসওয়ার্ড `123456`
- **অ্যাডমিন / স্কলার:** `admin@firsttakbir.org` / পাসওয়ার্ড `admin123`
