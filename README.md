# 📅 WA Scheduler Chatbot

Chatbot WhatsApp untuk mencatat dan mengingatkan jadwal kegiatan harian kamu secara otomatis setiap pagi.

## ✨ Fitur

- 💬 **Input via Chat WA** — Cukup kirim pesan, jadwal langsung tersimpan
- 🌅 **Pengingat Pagi Otomatis** — Dikirim setiap pagi jam 07:00 WIB
- ✅ **Tandai Selesai** — Balas "selesai 1" untuk tandai jadwal selesai
- 🗑️ **Hapus Jadwal** — Balas "hapus 2" untuk menghapus jadwal
- 📋 **Dashboard Web** — Lihat semua jadwal di browser
- 🤖 **Simulasi Chat** — Tes chatbot langsung dari dashboard

---

## 🚀 Cara Setup

### 1. Install Dependencies

```bash
cd wa-scheduler
npm install
```

### 2. Daftar Twilio (GRATIS)

1. Buka https://www.twilio.com/try-twilio → Daftar akun gratis
2. Masuk ke **Console** → catat **Account SID** dan **Auth Token**
3. Buka **Messaging → Try it out → Send a WhatsApp message**
4. Ikuti instruksi untuk **join sandbox** (kirim kode ke nomor Twilio)
5. Catat nomor sandbox: `+14155238886`

### 3. Setup Konfigurasi

```bash
# Salin file .env
cp .env.example .env

# Edit file .env dengan text editor
nano .env
```

Isi variabel berikut di `.env`:

```env
TWILIO_ACCOUNT_SID=ACxxxxx          # dari Twilio Console
TWILIO_AUTH_TOKEN=xxxxx             # dari Twilio Console
TWILIO_FROM=whatsapp:+14155238886   # nomor sandbox Twilio
MY_WHATSAPP=whatsapp:+6281234567890 # nomor WA kamu (format internasional)
REMINDER_TIME=07:00                  # jam pengingat pagi
PORT=3000
```

### 4. Jalankan Server

```bash
npm start
```

Buka browser: http://localhost:3000

### 5. Hubungkan Webhook ke Twilio

Twilio butuh URL publik untuk meneruskan pesan WA ke server kamu.

**Pakai ngrok (mudah & gratis):**

```bash
# Install ngrok: https://ngrok.com
ngrok http 3000
```

Salin URL yang muncul, contoh: `https://abc123.ngrok.io`

Di **Twilio Console → Messaging → Settings → WhatsApp Sandbox Settings**:
- Set **When a message comes in** → `https://abc123.ngrok.io/webhook`
- Method: **HTTP POST**
- Klik **Save**

---

## 💬 Cara Pakai via WhatsApp

Kirim pesan ke nomor Twilio Sandbox:

| Pesan | Fungsi |
|-------|--------|
| `09:00 Meeting dengan klien` | Tambah jadwal jam 09:00 |
| `13.30 Makan siang` | Tambah jadwal jam 13:30 |
| `daftar` | Lihat semua jadwal |
| `selesai 1` | Tandai jadwal #1 selesai |
| `hapus 2` | Hapus jadwal #2 |
| `catat Beli obat` | Catatan tanpa waktu |

---

## 📁 Struktur File

```
wa-scheduler/
├── server.js          # Server utama (Express + Twilio + Cron)
├── package.json
├── .env               # Konfigurasi (buat dari .env.example)
├── .env.example       # Template konfigurasi
├── data/
│   └── schedules.json # Database jadwal (auto-dibuat)
└── public/
    └── index.html     # Dashboard web
```

---

## 🔧 Deploy ke Server (Opsional)

Untuk pengingat otomatis berjalan 24/7, deploy ke:

**Railway.app (gratis):**
```bash
# Install Railway CLI
npm install -g @railway/cli
railway login
railway init
railway up
```

**Render.com / VPS / Heroku** — tambahkan environment variables dari `.env`

---

## ❓ Troubleshooting

**Pesan tidak masuk:**
- Pastikan sudah join sandbox Twilio
- Periksa URL webhook di Twilio Console
- Cek apakah ngrok masih berjalan

**Pengingat tidak terkirim:**
- Pastikan `MY_WHATSAPP` sudah benar
- Cek zona waktu (`Asia/Jakarta`)
- Klik "Tes Pengingat Pagi" di dashboard untuk tes manual

**Error Twilio:**
- Periksa `TWILIO_ACCOUNT_SID` dan `TWILIO_AUTH_TOKEN`
- Pastikan saldo Twilio cukup (untuk production)
