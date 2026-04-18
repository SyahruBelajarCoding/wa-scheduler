require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cron = require('node-cron');
const twilio = require('twilio');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use(express.static('public'));

// ─── CONFIG ───────────────────────────────────────────────────────
if (!process.env.TWILIO_ACCOUNT_SID) throw new Error('❌ TWILIO_ACCOUNT_SID belum diisi di .env');
if (!process.env.TWILIO_AUTH_TOKEN)  throw new Error('❌ TWILIO_AUTH_TOKEN belum diisi di .env');

const CONFIG = {
  accountSid:   process.env.TWILIO_ACCOUNT_SID,
  authToken:    process.env.TWILIO_AUTH_TOKEN,
  fromNumber:   process.env.TWILIO_FROM     || 'whatsapp:+14155238886',
  toNumber:     process.env.MY_WHATSAPP     || 'whatsapp:+6285763001595',
  reminderTime: process.env.REMINDER_TIME   || '07:00',
  port:         process.env.PORT            || 3000,
};

const DATA_FILE = path.join(__dirname, 'data', 'schedules.json');

// ─── STORAGE ──────────────────────────────────────────────────────
function loadData() {
  try {
    if (!fs.existsSync(path.dirname(DATA_FILE))) {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    }
    if (!fs.existsSync(DATA_FILE)) return { schedules: [], logs: [] };
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { schedules: [], logs: [] };
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function addLog(message, type = 'info') {
  const data = loadData();
  data.logs = data.logs || [];
  data.logs.unshift({ message, type, time: new Date().toISOString() });
  data.logs = data.logs.slice(0, 100);
  saveData(data);
}

// ─── PARSER JADWAL DARI CHAT ──────────────────────────────────────
function parseScheduleFromChat(text) {
  const lower = text.toLowerCase().trim();

  // Perintah hapus
  if (lower.startsWith('hapus') || lower.startsWith('delete') || lower.startsWith('hilangkan')) {
    const numMatch = text.match(/\d+/);
    return { action: 'delete', index: numMatch ? parseInt(numMatch[0]) - 1 : null };
  }

  // Perintah lihat daftar
  if (lower.includes('lihat') || lower.includes('daftar') || lower.includes('jadwal') || lower.includes('list')) {
    return { action: 'list' };
  }

  // Perintah tambah jadwal
  const timePatterns = [
    { regex: /(\d{1,2})[:\.](\d{2})\s*(am|pm)?\s+(.+)/i,        actIdx: 4 },
    { regex: /tambah\s+(\d{1,2})[:\.](\d{2})\s*(am|pm)?\s+(.+)/i, actIdx: 4 },
    { regex: /jam\s+(\d{1,2})[:\.](\d{2})\s+(.*)/i,              actIdx: 3 },
  ];

  for (const { regex, actIdx } of timePatterns) {
    const match = text.match(regex);
    if (match) {
      let hour = parseInt(match[1]);
      const min = parseInt(match[2]);
      const ampm = match[3]?.toLowerCase();
      const activity = match[actIdx]?.trim();

      if (ampm === 'pm' && hour < 12) hour += 12;
      if (ampm === 'am' && hour === 12) hour = 0;

      const time = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      return { action: 'add', time, activity, original: text };
    }
  }

  // Tanpa waktu — simpan sebagai catatan
  if (lower.startsWith('catat') || lower.startsWith('note') || lower.startsWith('todo')) {
    const activity = text.replace(/^(catat|note|todo)\s*/i, '').trim();
    return { action: 'add', time: null, activity, original: text };
  }

  return { action: 'unknown', original: text };
}

// ─── FORMAT PESAN BALASAN ─────────────────────────────────────────
function formatScheduleList(schedules) {
  if (!schedules.length) {
    return '📋 Jadwalmu masih kosong.\n\nKirim jadwal seperti ini:\n• *09:00 Meeting kantor*\n• *13:30 Makan siang*\n• *15:00 Review laporan*';
  }

  const sorted = [...schedules].sort((a, b) => {
    if (!a.time && !b.time) return 0;
    if (!a.time) return 1;
    if (!b.time) return -1;
    return a.time.localeCompare(b.time);
  });

  let msg = '📋 *JADWAL HARI INI*\n\n';
  sorted.forEach((s, i) => {
    const done = s.done ? '✅' : '⏰';
    const time = s.time ? `*${s.time}*  ` : '📌  ';
    msg += `${done} ${i + 1}. ${time}${s.activity}\n`;
  });
  msg += '\n_Ketik "selesai [nomor]" atau "hapus [nomor]" untuk update_';
  return msg;
}

function formatReminderMessage(schedules) {
  const sorted = [...schedules]
    .filter(s => !s.done)
    .sort((a, b) => {
      if (!a.time && !b.time) return 0;
      if (!a.time) return 1;
      if (!b.time) return -1;
      return a.time.localeCompare(b.time);
    });

  if (!sorted.length) {
    return '🌅 *Selamat Pagi!*\n\nHari ini tidak ada jadwal. Mau tambah kegiatan hari ini? Kirim saja formatnya:\n_09:00 Meeting dengan tim_';
  }

  const now = new Date().toLocaleDateString('id-ID', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });

  let msg = `🌅 *Selamat Pagi! Semangat ya!*\n📅 ${now}\n\n*Jadwal hari ini:*\n\n`;
  sorted.forEach((s, i) => {
    const time = s.time ? `⏰ ${s.time}  ` : '📌  ';
    msg += `${i + 1}. ${time}${s.activity}\n`;
  });
  msg += `\n_Ada ${sorted.length} kegiatan hari ini. Semangat! 💪_`;
  return msg;
}

// ─── TWILIO CLIENT ────────────────────────────────────────────────
let twilioClient = null;
try {
  twilioClient = twilio(CONFIG.accountSid, CONFIG.authToken);
} catch (e) {
  console.log('Twilio tidak terkonfigurasi:', e.message);
}

async function sendWhatsApp(to, message) {
  if (!twilioClient) {
    console.log('[SIMULATE] Kirim ke', to, ':', message.slice(0, 80));
    addLog(`[SIMULASI] Pesan ke ${to}: ${message.slice(0, 60)}...`, 'info');
    return;
  }
  try {
    await twilioClient.messages.create({ from: CONFIG.fromNumber, to, body: message });
    addLog(`✅ Pesan terkirim ke ${to}`, 'success');
  } catch (err) {
    addLog(`❌ Gagal kirim: ${err.message}`, 'error');
    throw err;
  }
}

// ─── WEBHOOK (menerima pesan dari WA) ────────────────────────────
app.post('/webhook', async (req, res) => {
  const from = req.body.From || '';
  const body = (req.body.Body || '').trim();

  console.log(`[WA IN] ${from}: ${body}`);
  addLog(`📨 Pesan masuk dari ${from}: "${body}"`, 'incoming');

  const data = loadData();
  data.schedules = data.schedules || [];

  const parsed = parseScheduleFromChat(body);
  let reply = '';

  switch (parsed.action) {
    case 'add': {
      const newItem = {
        id: Date.now(),
        time: parsed.time,
        activity: parsed.activity,
        done: false,
        createdAt: new Date().toISOString(),
      };
      data.schedules.push(newItem);
      saveData(data);
      const timeStr = parsed.time ? `jam *${parsed.time}*` : 'tanpa waktu';
      reply = `✅ *Jadwal ditambahkan!*\n\n⏰ ${timeStr}\n📝 ${parsed.activity}\n\nKetik *"daftar"* untuk lihat semua jadwal.`;
      addLog(`➕ Jadwal baru: ${parsed.time || 'no-time'} - ${parsed.activity}`, 'success');
      break;
    }
    case 'list': {
      reply = formatScheduleList(data.schedules);
      break;
    }
    case 'delete': {
      const sorted = [...data.schedules].sort((a, b) => {
        if (!a.time && !b.time) return 0;
        if (!a.time) return 1;
        if (!b.time) return -1;
        return a.time.localeCompare(b.time);
      });
      if (parsed.index !== null && sorted[parsed.index]) {
        const deleted = sorted[parsed.index];
        data.schedules = data.schedules.filter(s => s.id !== deleted.id);
        saveData(data);
        reply = `🗑️ Jadwal dihapus:\n_${deleted.time ? deleted.time + ' - ' : ''}${deleted.activity}_`;
        addLog(`🗑️ Hapus jadwal: ${deleted.activity}`, 'warning');
      } else {
        reply = '❌ Nomor jadwal tidak ditemukan. Ketik *"daftar"* untuk melihat nomor jadwal.';
      }
      break;
    }
    default: {
      const doneMatch = body.match(/^(selesai|done|✅)\s+(\d+)/i);
      if (doneMatch) {
        const idx = parseInt(doneMatch[2]) - 1;
        const sortedItems = [...data.schedules].sort((a, b) => {
          if (!a.time && !b.time) return 0;
          if (!a.time) return 1;
          if (!b.time) return -1;
          return a.time.localeCompare(b.time);
        });
        if (sortedItems[idx]) {
          const target = sortedItems[idx];
          const scheduleIdx = data.schedules.findIndex(s => s.id === target.id);
          data.schedules[scheduleIdx].done = true;
          saveData(data);
          reply = `✅ *Selesai!*\n_${target.time ? target.time + ' - ' : ''}${target.activity}_\n\nGood job! 🎉`;
          addLog(`✅ Selesai: ${target.activity}`, 'success');
          break;
        }
      }
      reply = `Halo! 👋 Saya adalah *Asisten Jadwal* kamu.\n\n*Cara pakai:*\n• Kirim jadwal: _09:00 Meeting kantor_\n• Lihat jadwal: _daftar_\n• Tandai selesai: _selesai 1_\n• Hapus jadwal: _hapus 2_\n\nCoba kirim jadwalmu sekarang! 😊`;
    }
  }

  if (reply && from) {
    await sendWhatsApp(from, reply);
  }

  res.set('Content-Type', 'text/xml');
  res.send('<Response></Response>');
});

// ─── CRON: Pengingat Pagi ─────────────────────────────────────────
const [reminderHour, reminderMin] = CONFIG.reminderTime.split(':').map(Number);
cron.schedule(`${reminderMin} ${reminderHour} * * *`, async () => {
  console.log('[CRON] Mengirim pengingat pagi...');
  const data = loadData();
  const msg = formatReminderMessage(data.schedules || []);
  try {
    await sendWhatsApp(CONFIG.toNumber, msg);
    addLog(`🌅 Pengingat pagi terkirim jam ${CONFIG.reminderTime}`, 'success');
  } catch (err) {
    addLog(`❌ Gagal kirim pengingat: ${err.message}`, 'error');
  }
}, { timezone: 'Asia/Jakarta' });

// ─── API ROUTES (untuk dashboard) ────────────────────────────────
app.get('/api/schedules', (req, res) => {
  const data = loadData();
  res.json(data.schedules || []);
});

app.post('/api/schedules', (req, res) => {
  const { time, activity } = req.body;
  if (!activity) return res.status(400).json({ error: 'Activity required' });
  if (activity.length > 200) return res.status(400).json({ error: 'Aktivitas terlalu panjang (maks 200 karakter)' });
  if (time && !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Format waktu salah, gunakan HH:MM' });

  const data = loadData();
  const item = {
    id: Date.now(),
    time: time || null,
    activity,
    done: false,
    createdAt: new Date().toISOString(),
  };
  data.schedules.push(item);
  saveData(data);
  addLog(`➕ [Dashboard] Jadwal baru: ${time || 'no-time'} - ${activity}`, 'success');
  res.json(item);
});

app.patch('/api/schedules/:id', (req, res) => {
  const data = loadData();
  const idx = data.schedules.findIndex(s => s.id === parseInt(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  data.schedules[idx] = { ...data.schedules[idx], ...req.body };
  saveData(data);
  res.json(data.schedules[idx]);
});

app.delete('/api/schedules/:id', (req, res) => {
  const data = loadData();
  data.schedules = data.schedules.filter(s => s.id !== parseInt(req.params.id));
  saveData(data);
  res.json({ ok: true });
});

app.get('/api/logs', (req, res) => {
  const data = loadData();
  res.json(data.logs || []);
});

app.post('/api/test-reminder', async (req, res) => {
  const data = loadData();
  const msg = formatReminderMessage(data.schedules || []);
  try {
    await sendWhatsApp(CONFIG.toNumber, msg);
    res.json({ ok: true, message: 'Test pengingat terkirim!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/config', (req, res) => {
  res.json({
    reminderTime: CONFIG.reminderTime,
    toNumber: CONFIG.toNumber,
    fromNumber: CONFIG.fromNumber,
    twilioConfigured: twilioClient !== null,
  });
});

// ─── START ────────────────────────────────────────────────────────
app.listen(CONFIG.port, () => {
  console.log(`\n🤖 WA Scheduler berjalan di http://localhost:${CONFIG.port}`);
  console.log(`📅 Pengingat pagi dijadwalkan: ${CONFIG.reminderTime} WIB`);
  console.log(`📱 Nomor WA: ${CONFIG.toNumber}`);
  console.log(`\n🔗 Webhook URL: http://localhost:${CONFIG.port}/webhook\n`);
});