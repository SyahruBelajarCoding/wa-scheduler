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
  reminderTime: process.env.REMINDER_TIME   || '07:00',
  port:         process.env.PORT            || 3000,
};

const DATA_FILE = path.join(__dirname, 'data', 'schedules.json');

// ─── STRUKTUR DATA ────────────────────────────────────────────────
// {
//   groups: {
//     "KODE123": {
//       id, name, createdBy, members: [nomor], schedules: [], createdAt
//     }
//   },
//   users: {
//     "whatsapp:+628xxx": { groupId: "KODE123" }
//   },
//   logs: []
// }

// ─── STORAGE ──────────────────────────────────────────────────────
function loadData() {
  try {
    if (!fs.existsSync(path.dirname(DATA_FILE))) {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    }
    if (!fs.existsSync(DATA_FILE)) return { groups: {}, users: {}, logs: [] };
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { groups: {}, users: {}, logs: [] };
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

// ─── GENERATE KODE GRUP ───────────────────────────────────────────
function generateGroupCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// ─── HELPER USER & GRUP ───────────────────────────────────────────
function getUserGroup(data, userNumber) {
  const user = data.users[userNumber];
  if (!user || !user.groupId) return null;
  return data.groups[user.groupId] || null;
}

function getGroupSchedules(group) {
  return group.schedules || [];
}

// ─── PARSER PERINTAH ─────────────────────────────────────────────
function parseCommand(text) {
  const lower = text.toLowerCase().trim();

  // Buat grup baru
  if (lower.startsWith('buat grup') || lower.startsWith('buat group')) {
    const name = text.replace(/^buat\s+gru?p\s*/i, '').trim();
    return { action: 'create_group', name: name || 'Grup Baru' };
  }

  // Gabung grup
  if (lower.startsWith('gabung') || lower.startsWith('join')) {
    const code = text.replace(/^(gabung|join)\s*/i, '').trim().toUpperCase();
    return { action: 'join_group', code };
  }

  // Info grup
  if (lower.includes('info grup') || lower.includes('info group') || lower.includes('anggota')) {
    return { action: 'group_info' };
  }

  // Keluar grup
  if (lower.startsWith('keluar') || lower.startsWith('leave')) {
    return { action: 'leave_group' };
  }

  // Perintah hapus jadwal
  if (lower.startsWith('hapus') || lower.startsWith('delete') || lower.startsWith('hilangkan')) {
    const numMatch = text.match(/\d+/);
    return { action: 'delete', index: numMatch ? parseInt(numMatch[0]) - 1 : null };
  }

  // Lihat daftar jadwal
  if (lower.includes('lihat') || lower.includes('daftar') || lower.includes('jadwal') || lower.includes('list')) {
    return { action: 'list' };
  }

  // Tambah jadwal dengan waktu
  const timePatterns = [
    { regex: /(\d{1,2})[:\.](\d{2})\s*(am|pm)?\s+(.+)/i,         actIdx: 4 },
    { regex: /tambah\s+(\d{1,2})[:\.](\d{2})\s*(am|pm)?\s+(.+)/i, actIdx: 4 },
    { regex: /jam\s+(\d{1,2})[:\.](\d{2})\s+(.*)/i,               actIdx: 3 },
  ];

  for (const { regex, actIdx } of timePatterns) {
    const match = text.match(regex);
    if (match) {
      let hour = parseInt(match[1]);
      const min  = parseInt(match[2]);
      const ampm = match[3]?.toLowerCase();
      const activity = match[actIdx]?.trim();
      if (ampm === 'pm' && hour < 12) hour += 12;
      if (ampm === 'am' && hour === 12) hour = 0;
      const time = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      return { action: 'add', time, activity, original: text };
    }
  }

  // Catatan tanpa waktu
  if (lower.startsWith('catat') || lower.startsWith('note') || lower.startsWith('todo')) {
    const activity = text.replace(/^(catat|note|todo)\s*/i, '').trim();
    return { action: 'add', time: null, activity, original: text };
  }

  return { action: 'unknown', original: text };
}

// ─── FORMAT PESAN ─────────────────────────────────────────────────
function formatScheduleList(group) {
  const schedules = getGroupSchedules(group);
  const groupName = group.name;

  if (!schedules.length) {
    return `📋 Jadwal grup *${groupName}* masih kosong.\n\nKirim jadwal seperti ini:\n• *09:00 Meeting kantor*\n• *13:30 Makan siang*\n• *15:00 Review laporan*`;
  }

  const sorted = [...schedules].sort((a, b) => {
    if (!a.time && !b.time) return 0;
    if (!a.time) return 1;
    if (!b.time) return -1;
    return a.time.localeCompare(b.time);
  });

  let msg = `📋 *JADWAL GRUP ${groupName.toUpperCase()}*\n\n`;
  sorted.forEach((s, i) => {
    const done = s.done ? '✅' : '⏰';
    const time = s.time ? `*${s.time}*  ` : '📌  ';
    const by = s.addedBy ? ` _(${s.addedBy})_` : '';
    msg += `${done} ${i + 1}. ${time}${s.activity}${by}\n`;
  });
  msg += '\n_Ketik "selesai [nomor]" atau "hapus [nomor]" untuk update_';
  return msg;
}

function formatReminderMessage(group) {
  const schedules = getGroupSchedules(group).filter(s => !s.done);
  const sorted = [...schedules].sort((a, b) => {
    if (!a.time && !b.time) return 0;
    if (!a.time) return 1;
    if (!b.time) return -1;
    return a.time.localeCompare(b.time);
  });

  if (!sorted.length) {
    return `🌅 *Selamat Pagi, Grup ${group.name}!*\n\nHari ini tidak ada jadwal. Mau tambah? Kirim:\n_09:00 Meeting dengan tim_`;
  }

  const now = new Date().toLocaleDateString('id-ID', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });

  let msg = `🌅 *Selamat Pagi, Grup ${group.name}! Semangat ya!*\n📅 ${now}\n\n*Jadwal hari ini:*\n\n`;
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

// ─── BROADCAST KE SEMUA ANGGOTA GRUP ────────────────────────────
async function broadcastToGroup(group, message, excludeNumber = null) {
  const members = group.members || [];
  for (const member of members) {
    if (member === excludeNumber) continue;
    try {
      await sendWhatsApp(member, message);
    } catch (err) {
      console.log(`Gagal broadcast ke ${member}:`, err.message);
    }
  }
}

// ─── WEBHOOK ─────────────────────────────────────────────────────
app.post('/webhook', async (req, res) => {
  const from    = req.body.From || '';
  const body    = (req.body.Body || '').trim();
  const senderName = from.replace('whatsapp:', '');

  console.log(`[WA IN] ${from}: ${body}`);
  addLog(`📨 Pesan masuk dari ${from}: "${body}"`, 'incoming');

  const data = loadData();
  data.groups = data.groups || {};
  data.users  = data.users  || {};

  const parsed   = parseCommand(body);
  const group    = getUserGroup(data, from);
  let reply      = '';

  switch (parsed.action) {
    case 'create_group': {
      // Cek apakah sudah di grup
      if (group) {
        reply = `❌ Kamu sudah bergabung di grup *${group.name}*.\nKetik *"keluar"* dulu sebelum membuat grup baru.`;
        break;
      }
      // Buat kode unik
      let code;
      do { code = generateGroupCode(); } while (data.groups[code]);

      const newGroup = {
        id: code,
        name: parsed.name,
        createdBy: from,
        members: [from],
        schedules: [],
        createdAt: new Date().toISOString(),
      };
      data.groups[code] = newGroup;
      data.users[from]  = { groupId: code };
      saveData(data);

      reply = `✅ *Grup berhasil dibuat!*\n\n👥 Nama Grup: *${parsed.name}*\n🔑 Kode Grup: *${code}*\n\nBagikan kode ini ke temanmu:\n_"gabung ${code}"_`;
      addLog(`🆕 Grup baru: ${parsed.name} (${code}) oleh ${from}`, 'success');
      break;
    }

    case 'join_group': {
      if (group) {
        reply = `❌ Kamu sudah bergabung di grup *${group.name}*.\nKetik *"keluar"* dulu sebelum bergabung ke grup lain.`;
        break;
      }
      const targetGroup = data.groups[parsed.code];
      if (!targetGroup) {
        reply = `❌ Kode grup *${parsed.code}* tidak ditemukan.\nPastikan kode sudah benar (huruf kapital semua).`;
        break;
      }
      targetGroup.members.push(from);
      data.users[from] = { groupId: parsed.code };
      saveData(data);

      reply = `✅ *Berhasil bergabung ke grup ${targetGroup.name}!*\n\n👥 Anggota sekarang: ${targetGroup.members.length} orang\n\nKetik *"daftar"* untuk lihat jadwal grup.`;
      addLog(`👤 ${from} bergabung ke grup ${targetGroup.name}`, 'success');

      // Notifikasi ke anggota lain
      await broadcastToGroup(targetGroup, `👋 *${senderName}* baru saja bergabung ke grup *${targetGroup.name}*!`, from);
      break;
    }

    case 'group_info': {
      if (!group) {
        reply = `❌ Kamu belum bergabung ke grup manapun.\n\nKetik *"buat grup [nama]"* untuk buat grup baru\natau *"gabung [kode]"* untuk bergabung.`;
        break;
      }
      const memberCount = group.members.length;
      const schedCount  = getGroupSchedules(group).filter(s => !s.done).length;
      reply = `ℹ️ *INFO GRUP*\n\n👥 Nama: *${group.name}*\n🔑 Kode: *${group.id}*\n👤 Anggota: *${memberCount} orang*\n📋 Jadwal aktif: *${schedCount} kegiatan*\n\nBagikan kode *${group.id}* ke teman agar bisa bergabung!`;
      break;
    }

    case 'leave_group': {
      if (!group) {
        reply = `❌ Kamu belum bergabung ke grup manapun.`;
        break;
      }
      const leavingGroupName = group.name;
      group.members = group.members.filter(m => m !== from);
      delete data.users[from];

      // Hapus grup jika sudah kosong
      if (group.members.length === 0) {
        delete data.groups[group.id];
        addLog(`🗑️ Grup ${leavingGroupName} dihapus karena kosong`, 'warning');
      }
      saveData(data);

      reply = `👋 Kamu sudah keluar dari grup *${leavingGroupName}*.\n\nKetik *"buat grup [nama]"* untuk buat grup baru.`;
      addLog(`🚪 ${from} keluar dari grup ${leavingGroupName}`, 'warning');

      await broadcastToGroup(group, `🚪 *${senderName}* keluar dari grup *${leavingGroupName}*.`);
      break;
    }

    case 'add': {
      if (!group) {
        reply = `❌ Kamu belum bergabung ke grup manapun.\n\nKetik *"buat grup [nama]"* untuk buat grup baru\natau *"gabung [kode]"* untuk bergabung ke grup teman.`;
        break;
      }
      const newItem = {
        id: Date.now(),
        time: parsed.time,
        activity: parsed.activity,
        done: false,
        addedBy: senderName,
        createdAt: new Date().toISOString(),
      };
      group.schedules = group.schedules || [];
      group.schedules.push(newItem);
      saveData(data);

      const timeStr = parsed.time ? `jam *${parsed.time}*` : 'tanpa waktu';
      reply = `✅ *Jadwal ditambahkan ke grup ${group.name}!*\n\n⏰ ${timeStr}\n📝 ${parsed.activity}\n\nKetik *"daftar"* untuk lihat semua jadwal.`;
      addLog(`➕ Jadwal baru di grup ${group.name}: ${parsed.time || 'no-time'} - ${parsed.activity}`, 'success');

      // Notifikasi ke anggota lain
      await broadcastToGroup(group,
        `📢 *${senderName}* menambahkan jadwal baru:\n⏰ ${timeStr}\n📝 ${parsed.activity}`,
        from
      );
      break;
    }

    case 'list': {
      if (!group) {
        reply = `❌ Kamu belum bergabung ke grup manapun.\n\nKetik *"buat grup [nama]"* atau *"gabung [kode]"*.`;
        break;
      }
      reply = formatScheduleList(group);
      break;
    }

    case 'delete': {
      if (!group) {
        reply = `❌ Kamu belum bergabung ke grup manapun.`;
        break;
      }
      const sortedSched = [...getGroupSchedules(group)].sort((a, b) => {
        if (!a.time && !b.time) return 0;
        if (!a.time) return 1;
        if (!b.time) return -1;
        return a.time.localeCompare(b.time);
      });
      if (parsed.index !== null && sortedSched[parsed.index]) {
        const deleted = sortedSched[parsed.index];
        group.schedules = group.schedules.filter(s => s.id !== deleted.id);
        saveData(data);
        reply = `🗑️ Jadwal dihapus dari grup *${group.name}*:\n_${deleted.time ? deleted.time + ' - ' : ''}${deleted.activity}_`;
        addLog(`🗑️ Hapus jadwal di grup ${group.name}: ${deleted.activity}`, 'warning');
        await broadcastToGroup(group,
          `🗑️ *${senderName}* menghapus jadwal:\n_${deleted.time ? deleted.time + ' - ' : ''}${deleted.activity}_`,
          from
        );
      } else {
        reply = '❌ Nomor jadwal tidak ditemukan. Ketik *"daftar"* untuk melihat nomor jadwal.';
      }
      break;
    }

    default: {
      // Cek perintah "selesai [nomor]"
      const doneMatch = body.match(/^(selesai|done|✅)\s+(\d+)/i);
      if (doneMatch && group) {
        const idx = parseInt(doneMatch[2]) - 1;
        const sortedItems = [...getGroupSchedules(group)].sort((a, b) => {
          if (!a.time && !b.time) return 0;
          if (!a.time) return 1;
          if (!b.time) return -1;
          return a.time.localeCompare(b.time);
        });
        if (sortedItems[idx]) {
          const target = sortedItems[idx];
          const schedIdx = group.schedules.findIndex(s => s.id === target.id);
          group.schedules[schedIdx].done = true;
          saveData(data);
          reply = `✅ *Selesai!*\n_${target.time ? target.time + ' - ' : ''}${target.activity}_\n\nGood job! 🎉`;
          addLog(`✅ Selesai di grup ${group.name}: ${target.activity}`, 'success');
          await broadcastToGroup(group,
            `✅ *${senderName}* menandai selesai:\n_${target.time ? target.time + ' - ' : ''}${target.activity}_`,
            from
          );
          break;
        }
      }

      reply = `Halo! 👋 Saya adalah *Asisten Jadwal Grup* kamu.\n\n*Cara pakai:*\n• Buat grup: _buat grup Kelas A_\n• Gabung grup: _gabung KODE123_\n• Tambah jadwal: _09:00 Meeting_\n• Lihat jadwal: _daftar_\n• Tandai selesai: _selesai 1_\n• Hapus jadwal: _hapus 1_\n• Info grup: _info grup_\n• Keluar grup: _keluar_`;
    }
  }

  if (reply && from) {
    await sendWhatsApp(from, reply);
  }

  res.set('Content-Type', 'text/xml');
  res.send('<Response></Response>');
});

// ─── CRON: Pengingat Pagi ke Semua Grup ──────────────────────────
const [reminderHour, reminderMin] = CONFIG.reminderTime.split(':').map(Number);
cron.schedule(`${reminderMin} ${reminderHour} * * *`, async () => {
  console.log('[CRON] Mengirim pengingat pagi ke semua grup...');
  const data = loadData();
  for (const groupId in data.groups) {
    const group = data.groups[groupId];
    const msg = formatReminderMessage(group);
    for (const member of group.members) {
      try {
        await sendWhatsApp(member, msg);
      } catch (err) {
        addLog(`❌ Gagal kirim reminder ke ${member}: ${err.message}`, 'error');
      }
    }
    addLog(`🌅 Pengingat pagi terkirim ke grup ${group.name}`, 'success');
  }
}, { timezone: 'Asia/Jakarta' });

// ─── API ROUTES (untuk dashboard) ────────────────────────────────
app.get('/api/groups', (req, res) => {
  const data = loadData();
  res.json(data.groups || {});
});

app.get('/api/groups/:id/schedules', (req, res) => {
  const data  = loadData();
  const group = data.groups[req.params.id];
  if (!group) return res.status(404).json({ error: 'Grup tidak ditemukan' });
  res.json(group.schedules || []);
});

app.post('/api/groups/:id/schedules', (req, res) => {
  const { time, activity } = req.body;
  if (!activity) return res.status(400).json({ error: 'Activity required' });
  if (activity.length > 200) return res.status(400).json({ error: 'Aktivitas terlalu panjang (maks 200 karakter)' });
  if (time && !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Format waktu salah, gunakan HH:MM' });

  const data  = loadData();
  const group = data.groups[req.params.id];
  if (!group) return res.status(404).json({ error: 'Grup tidak ditemukan' });

  const item = { id: Date.now(), time: time || null, activity, done: false, addedBy: 'Dashboard', createdAt: new Date().toISOString() };
  group.schedules = group.schedules || [];
  group.schedules.push(item);
  saveData(data);
  addLog(`➕ [Dashboard] Jadwal baru di grup ${group.name}: ${activity}`, 'success');
  res.json(item);
});

app.patch('/api/groups/:id/schedules/:schedId', (req, res) => {
  const data  = loadData();
  const group = data.groups[req.params.id];
  if (!group) return res.status(404).json({ error: 'Grup tidak ditemukan' });
  const idx = group.schedules.findIndex(s => s.id === parseInt(req.params.schedId));
  if (idx === -1) return res.status(404).json({ error: 'Jadwal tidak ditemukan' });
  group.schedules[idx] = { ...group.schedules[idx], ...req.body };
  saveData(data);
  res.json(group.schedules[idx]);
});

app.delete('/api/groups/:id/schedules/:schedId', (req, res) => {
  const data  = loadData();
  const group = data.groups[req.params.id];
  if (!group) return res.status(404).json({ error: 'Grup tidak ditemukan' });
  group.schedules = group.schedules.filter(s => s.id !== parseInt(req.params.schedId));
  saveData(data);
  res.json({ ok: true });
});

app.get('/api/logs', (req, res) => {
  const data = loadData();
  res.json(data.logs || []);
});

app.get('/api/config', (req, res) => {
  res.json({
    reminderTime: CONFIG.reminderTime,
    fromNumber: CONFIG.fromNumber,
    twilioConfigured: twilioClient !== null,
  });
});

// ─── START ────────────────────────────────────────────────────────
app.listen(CONFIG.port, () => {
  console.log(`\n🤖 WA Scheduler Grup berjalan di http://localhost:${CONFIG.port}`);
  console.log(`📅 Pengingat pagi dijadwalkan: ${CONFIG.reminderTime} WIB`);
  console.log(`\n🔗 Webhook URL: http://localhost:${CONFIG.port}/webhook\n`);
});