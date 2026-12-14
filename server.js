const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');

// Modülleri ayrı klasörden çekiyoruz
const Message = require('./models/Message');
const Group = require('./models/Group');
const Settings = require('./models/Settings');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

let groupSettings = { icon: '', admins: [] };

// 🟢 VERİTABANI TABANLI AKTİF KULLANICI ŞEMASI (Puanlar ve Koleksiyon eklendi!)
const userSessionSchema = new mongoose.Schema({
    username: { type: String, required: true, unique: true },
    avatar: { type: String, default: '' },
    socketId: { type: String, required: true },
    points: { type: Number, default: 100 }, // Başlangıç hediyesi minik puan
    inventory: { type: Array, default: [] }, // Koleksiyona düşen arabalar
    lastSeen: { type: Date, default: Date.now },
    lastDaily: { type: String, default: '' },     // son günlük ödül günü (Türkiye saati, YYYY-AA-GG)
    streak: { type: Number, default: 0 },         // üst üste giriş günü
    tougeCleared: { type: Number, default: 0 },   // Kış Touge'da yenilen rakip sayısı (sunucuda tutulur)
    eventCleared: { type: Number, default: 0 },   // etkinlik aşamalarında yenilen rakip sayısı
    kusCleared: { type: Number, default: 0 },     // Kuşbakışı Touge'da yenilen rakip sayısı
    ownedItems: { type: Array, default: [] },     // mağazadan alınan eşyalar
    equippedBg: { type: String, default: '' },    // seçili arka plan
    carMods: { type: Array, default: [] }         // araç modifiyeleri: 'araba_id:parca:seviye' (ör. civic_ek9:engine:2)
});
const UserSession = mongoose.models.UserSession || mongoose.model('UserSession', userSessionSchema);

async function broadcastActiveUsers() {
    try {
        const activeSessions = await UserSession.find({});
        const users = activeSessions.map(u => ({
            username: u.username,
            avatar: u.avatar || '',
            points: u.points || 0
        }));
        io.emit('active_users', users);
    } catch (err) {
        console.error('Aktif kullanıcılar çekilemedi:', err);
    }
}

async function broadcastGroups() {
    const groups = await Group.find().sort({ timestamp: 1 });
    io.emit('update_groups', groups);
}

// 🔐 Gizli bilgiler Render > Environment kısmından gelir (yoksa eski değer kullanılır)
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb+srv://fatih:fatih123@cluster0.shfpkht.mongodb.net/project-tr?retryWrites=true&w=majority';
const ADMIN_PIN = process.env.ADMIN_PIN || '';   // boşsa PIN ile admin olma ve /puan komutu KAPALI

// 🎁 Günlük giriş ödülleri (7 günlük döngü) ve Kış Touge ödülleri
const DAILY_REWARDS = [5, 6, 8, 10, 12, 15, 25];
const TOUGE_REWARD = [2, 3, 4, 6, 8, 12, 14, 16, 18, 22];                // rakip sırasına göre
const TOUGE_MIN_TIME = [34, 38, 40, 42, 44, 46, 48, 51, 53, 57];         // saniye: bundan hızlı bitiş = hile sayılır
// Etkinlik aşamaları etkinlik.json içindeki "stages" listesinden okunur (yeni boss eklemek = listeye bir satır eklemek).
const DEFAULT_EVENT_STAGES = [{"name": "Fırtına Virajı • Tur 1", "driver": "Aylin", "rival": "r12_gordini", "skill": 0.86, "pace": 1.0, "seed": 101, "maxCurve": 7.4, "hairpins": 6, "len": 3400, "reward": 24, "minTime": 45}, {"name": "Fırtına Virajı • BOSS", "driver": "Deniz", "rival": "r21_turbo", "skill": 0.85, "pace": 1.0, "seed": 101, "maxCurve": 7.4, "hairpins": 6, "len": 3400, "reward": 26, "minTime": 46, "boss": true}, {"name": "Buzul Geçidi • Tur 1", "driver": "Tuna", "rival": "r25_turbo", "skill": 0.92, "pace": 1.0, "seed": 137, "maxCurve": 7.8, "hairpins": 7, "len": 3600, "reward": 28, "minTime": 48}, {"name": "Buzul Geçidi • BOSS", "driver": "Ayaz", "rival": "civic_ek9", "skill": 0.85, "pace": 1.0, "seed": 137, "maxCurve": 7.8, "hairpins": 7, "len": 3600, "reward": 32, "minTime": 50, "boss": true}, {"name": "Zirve Hattı • Tur 1", "driver": "Berk", "rival": "subaru_spec_d", "skill": 0.95, "pace": 1.0, "seed": 173, "maxCurve": 8.0, "hairpins": 8, "len": 3800, "reward": 36, "minTime": 52}, {"name": "Zirve Hattı • BOSS", "driver": "Yıldız \"Cosworth\"", "rival": "subaru_cs400", "skill": 0.85, "pace": 1.0, "seed": 173, "maxCurve": 8.0, "hairpins": 8, "len": 3800, "reward": 42, "minTime": 54, "boss": true}, {"name": "Kristal Vadi • Tur 1", "driver": "Lara", "rival": "clio_williams", "skill": 0.95, "pace": 1.0, "seed": 211, "maxCurve": 8.1, "hairpins": 8, "len": 3900, "reward": 34, "minTime": 54}, {"name": "Kristal Vadi • BOSS", "driver": "Mert", "rival": "fiat_131_abarth", "skill": 0.85, "pace": 1.0, "seed": 211, "maxCurve": 8.1, "hairpins": 8, "len": 3900, "reward": 38, "minTime": 54, "boss": true}, {"name": "Kutup Hattı • Tur 1", "driver": "Poyraz", "rival": "ford_focus_st", "skill": 0.96, "pace": 1.0, "seed": 257, "maxCurve": 8.3, "hairpins": 9, "len": 4100, "reward": 42, "minTime": 55}, {"name": "Kutup Hattı • FİNAL BOSS", "driver": "Kutup Kaan", "rival": "megane4_rs", "skill": 0.85, "pace": 1.0, "seed": 257, "maxCurve": 8.3, "hairpins": 9, "len": 4100, "reward": 50, "minTime": 55, "boss": true}];
// 🔧 ARAÇ MODİFİYE: her parça 3 seviye, puanla alınır (puan sunucuda düşer)
const MOD_PARTS = {
    engine: { name: 'Motor',  cost: [40, 80, 140] },   // seviye başına +%3 maksimum hız
    tires:  { name: 'Lastik', cost: [30, 60, 110] },   // seviye başına +%4 yol tutuş
    turbo:  { name: 'Turbo',  cost: [35, 70, 120] }    // seviye başına -%6 hızlanma süresi
};
function modsMap(arr) {
    const m = {};
    (Array.isArray(arr) ? arr : []).forEach(e => {
        const p = String(e).split(':'), lv = parseInt(p[2], 10);
        if (p.length === 3 && MOD_PARTS[p[1]] && lv >= 1 && lv <= 3) { m[p[0]] = m[p[0]] || {}; m[p[0]][p[1]] = Math.max(m[p[0]][p[1]] || 0, lv); }
    });
    return m;
}
const groupRate = {};   // grup kurma hız sınırı
const MIN_TIME_SLACK = 0.9;   // modifiyeli araçlar biraz hızlı bitirebilir; asgari süre kontrolü %10 esnek
// 🏔️ Kuşbakışı Touge puanları (5 aşama; son aşama boss)
const KUS_FIRST = [20, 25, 30, 35, 60, 40, 45, 50, 80];                  // ilk kez yenince
const KUS_REPEAT = [2, 2, 3, 3, 5, 4, 4, 5, 8];                      // tekrar yenince
const KUS_MIN_TIME = [30, 32, 34, 36, 40, 44, 48, 51, 54];               // saniye: bundan kısa süren yarış geçersiz (hile önlemi)
const KUS_REPEAT_HOURLY = 60;                            // tekrar galibiyetlerden saatte en fazla bu kadar puan (Infinity yaparsan sınırsız)
const kusHour = {};
const DAILY_POINT_LIMIT = 60;                            // oyundan günde en fazla kazanılabilecek puan (etkinlikte +60)
const dailyPts = {};
const trDay = (d) => (d || new Date()).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

// 🛒 Mağaza eşyaları ve etkinlik tarihi ayrı dosyalardan okunur (shop_items.json, etkinlik.json)
const fs = require('fs');
const path = require('path');
function loadJson(name, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(__dirname, name), 'utf8')); }
    catch (e) { console.error(name + ' okunamadı (varsayılan kullanılıyor):', e.message); return fallback; }
}
const SHOP_ITEMS = (() => {
    const a = loadJson('shop_items.json', []);
    return Array.isArray(a) ? a.filter(i => i && /^[a-z0-9_]{2,32}$/.test(String(i.id)) && typeof i.name === 'string' && Number.isFinite(Number(i.price))) : [];
})();
const EVENT = loadJson('etkinlik.json', null);
const clampN = (v, lo, hi, def) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
function eventStages() {
    const raw = EVENT && Array.isArray(EVENT.stages) && EVENT.stages.length ? EVENT.stages.slice(0, 12) : DEFAULT_EVENT_STAGES;
    return raw.map(x => ({
        reward: Math.floor(clampN(x && x.reward, 1, 80, 14)),
        minTime: clampN(x && x.minTime, 20, 300, 50),
        // aşağıdakiler sadece oyuna gösterilmek/kurulmak için istemciye gider
        name: String((x && x.name) || 'Etkinlik').slice(0, 40),
        driver: String((x && x.driver) || 'Rakip').slice(0, 40),
        rival: /^[a-z0-9_]{2,32}$/.test(String(x && x.rival)) ? String(x.rival) : '',
        skill: clampN(x && x.skill, 0.2, 1, 0.8),
        pace: clampN(x && x.pace, 0.6, 1.3, 1),
        boss: !!(x && x.boss),
        seed: Math.floor(clampN(x && x.seed, 1, 99999, 101)),
        maxCurve: clampN(x && x.maxCurve, 3, 9, 7),
        hairpins: Math.floor(clampN(x && x.hairpins, 0, 12, 5)),
        len: Math.floor(clampN(x && x.len, 1500, 5000, 3400))
    }));
}
const eventItemId = () => (EVENT && /^[a-z0-9_]{2,32}$/.test(String(EVENT.rewardItem)) ? EVENT.rewardItem : 'kis_kupa');
function eventState() {
    if (!EVENT || !EVENT.id || !/^\d{4}-\d{2}-\d{2}$/.test(String(EVENT.start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(EVENT.end))) return { active: false };
    const today = trDay();
    const active = today >= EVENT.start && today <= EVENT.end;
    return { active: active, id: EVENT.id, name: EVENT.name || 'Etkinlik', end: EVENT.end, daysLeft: active ? dayDiff(today, EVENT.end) + 1 : 0,
             stages: active ? eventStages() : [] };
}
const dailyLimit = () => DAILY_POINT_LIMIT + (eventState().active ? 60 : 0);

mongoose.connect(MONGODB_URI)
    .then(async () => {
        console.log('MongoDB Atlas bağlantısı başarılı! 🟢');
        
        await UserSession.updateMany({}, { socketId: 'disconnected' });

        let dbSettings = await Settings.findOne({ type: 'global' });
        if (!dbSettings) {
            dbSettings = new Settings({ type: 'global' });
            await dbSettings.save();
        }
        groupSettings.icon = dbSettings.icon;
        groupSettings.admins = dbSettings.admins;

    }).catch(err => console.error('MongoDB bağlantı hatası:', err));

app.use(express.static('public'));

io.on('connection', async (socket) => {
    console.log('Project TR hattına bağlandılar! 🚗');
    
    socket.emit('group_settings', groupSettings);
    broadcastGroups();
    broadcastActiveUsers();

    socket.join('global');
    socket.currentRoom = 'global';

    socket.on('set-username', async (data, callback) => {
        let username, avatar;
        if (typeof data === 'object') {
            username = data.username ? data.username.trim() : '';
            avatar = data.avatar || '';
        } else {
            username = data ? data.trim() : '';
            avatar = '';
        }

        if (!username) {
            return callback({ success: false, message: "Geçersiz isim kanka!" });
        }
        
        try {
            let user = await UserSession.findOne({ username: username });
            if (!user) {
                user = new UserSession({
                    username: username,
                    socketId: socket.id,
                    avatar: avatar || '',
                    points: 150, // Yeni kullanıcılara başlangıç puanı
                    inventory: ['AE86 Trueno (Başlangıç)']
                });
                await user.save();
            } else {
                user.socketId = socket.id;
                if (avatar) user.avatar = avatar;
                await user.save();
            }

            socket.username = username;
            callback({ success: true, points: user.points, inventory: user.inventory, tougeCleared: user.tougeCleared || 0, eventCleared: user.eventCleared || 0, kusCleared: user.kusCleared || 0, mods: modsMap(user.carMods), streak: user.streak || 0, event: eventState(), equippedBg: user.equippedBg || '' });
            broadcastActiveUsers();
        } catch (err) {
            console.error('Kullanıcı kaydedilemedi:', err);
            callback({ success: false, message: "Kayıt hatası!" });
        }
    });

    // 🎁 KUTU AÇMA VE ARAÇ DÜŞÜRME SİSTEMİ
    socket.on('open_box', async (cost, callback) => {
        if (!socket.username) return;
        try {
            let user = await UserSession.findOne({ username: socket.username });
            if (!user || user.points < cost) {
                return callback({ success: false, message: "Yetersiz puan kanka!" });
            }

            user.points -= cost;

            // Çıkabilecek efsane JDM / Koleksiyon arabaları
            const possibleCars = [
                { name: 'Nissan Skyline GT-R R34 V-Spec', rarity: 'Efsanevi 🌟' },
                { name: 'Mazda RX-7 FD3S (Spirit R)', rarity: 'Nadir 🔥' },
                { name: 'Toyota Supra MK4 (2JZ)', rarity: 'Efsanevi 🌟' },
                { name: 'Honda Civic EG6 SiR', rarity: 'Klasik ⚡' },
                { name: 'Mitsubishi Lancer Evolution IX', rarity: 'Nadir 🔥' },
                { name: 'Renault Toros SW (Project TR Special)', rarity: 'Özel Kasa 😎' }
            ];

            const wonCar = possibleCars[Math.floor(Math.random() * possibleCars.length)];
            user.inventory.push(wonCar.name);
            await user.save();

            callback({ 
                success: true, 
                remainingPoints: user.points, 
                wonCar: wonCar 
            });
            broadcastActiveUsers();
        } catch (err) {
            console.error('Kutu açma hatası:', err);
            callback({ success: false, message: "Sunucu hatası!" });
        }
    });

    // 🎮 ESKİ 'add_points' (herkes kendine puan yazabiliyordu) -> KAPATILDI
    socket.on('add_points', (earnedPoints, cb) => {
        if (typeof cb === 'function') cb({ success: false, message: 'Bu yöntem güvenlik için kapatıldı.' });
    });

    // 🏁 KIŞ TOUGE: yarış başlangıcı (sunucu süreyi ölçer). Aşama 0-5 normal, 6-9 etkinlik.
    socket.on('touge_start', async (stage, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        stage = Math.floor(Number(stage));
        if (!Number.isInteger(stage) || stage < 0 || stage >= TOUGE_REWARD.length + eventStages().length) return reply({ success: false });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            const isEv = stage >= TOUGE_REWARD.length;
            if (isEv) {
                if (!eventState().active) return reply({ success: false, message: 'Etkinlik sona erdi.' });
                if (stage - TOUGE_REWARD.length > (u.eventCleared || 0)) return reply({ success: false, message: 'Bu rakibin kilidi henüz açılmadı.' });
            } else if (stage > (u.tougeCleared || 0)) {
                return reply({ success: false, cleared: u.tougeCleared || 0, message: 'Bu rakibin kilidi henüz açılmadı.' });
            }
            socket.tougeRun = { stage: stage, t: Date.now() };
            reply({ success: true, cleared: u.tougeCleared || 0 });
        } catch (err) { console.error('touge_start hatası:', err); reply({ success: false }); }
    });

    // 🏁 KIŞ TOUGE: yarış bitişi (puanı sunucu hesaplar, istemci sadece "kazandım" der)
    socket.on('touge_finish', async (data, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        const run = socket.tougeRun; socket.tougeRun = null;
        if (!socket.username || !run || !data || Number(data.stage) !== run.stage) return reply({ success: false, message: 'Yarış kaydı bulunamadı.' });
        if (!data.won) return reply({ success: true, added: 0 });
        const isEv = run.stage >= TOUGE_REWARD.length;
        const idx = isEv ? run.stage - TOUGE_REWARD.length : run.stage;
        if (isEv && !eventState().active) return reply({ success: false, message: 'Etkinlik sona erdi.' });
        const evList = eventStages();
        const minTime = isEv ? (evList[idx] || {}).minTime : TOUGE_MIN_TIME[idx];
        if (!minTime) return reply({ success: false });
        const elapsed = (Date.now() - run.t) / 1000;
        if (elapsed < minTime * MIN_TIME_SLACK) return reply({ success: false, message: 'Süre geçersiz, puan verilmedi.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            const cleared = isEv ? (u.eventCleared || 0) : (u.tougeCleared || 0);
            if (idx > cleared) return reply({ success: false });
            const firstWin = idx === cleared;
            let reward = isEv ? evList[idx].reward : TOUGE_REWARD[idx];
            reward = firstWin ? reward + 3 : Math.ceil(reward / 2);
            const day = trDay();
            const rec = dailyPts[socket.username] && dailyPts[socket.username].day === day ? dailyPts[socket.username] : { day: day, total: 0 };
            const limit = dailyLimit();
            const left = limit - rec.total;
            const give = Math.max(0, Math.min(reward, left));
            const upd = { $max: isEv ? { eventCleared: idx + 1 } : { tougeCleared: idx + 1 } };
            if (give > 0) upd.$inc = { points: give };
            let item = '';
            if (isEv && firstWin && idx === evList.length - 1 && SHOP_ITEMS.some(i => i.id === eventItemId())) { upd.$addToSet = { ownedItems: eventItemId() }; item = eventItemId(); }
            await UserSession.updateOne({ username: socket.username }, upd);
            rec.total += give; dailyPts[socket.username] = rec;
            broadcastActiveUsers();
            reply({ success: true, added: give, left: limit - rec.total, firstWin: firstWin, cleared: Math.max(cleared, idx + 1), item: item,
                    message: give === 0 ? 'Bugünkü oyun puanı limitin doldu, yarın tekrar gel!' : '' });
        } catch (err) { console.error('touge_finish hatası:', err); reply({ success: false }); }
    });

    // 🏔️ KUŞBAKIŞI TOUGE: günlük sınır YOK. İlk galibiyet büyük puan, tekrar galibiyet küçük puan (saatlik tavanlı).
    socket.on('kus_start', async (stage, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        stage = Math.floor(Number(stage));
        if (!Number.isInteger(stage) || stage < 0 || stage >= KUS_FIRST.length) return reply({ success: false });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            if (stage > (u.kusCleared || 0)) return reply({ success: false, cleared: u.kusCleared || 0, message: 'Bu rakibin kilidi henüz açılmadı.' });
            socket.kusRun = { stage: stage, t: Date.now() };
            reply({ success: true, cleared: u.kusCleared || 0 });
        } catch (err) { console.error('kus_start hatası:', err); reply({ success: false }); }
    });
    socket.on('kus_finish', async (data, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        const run = socket.kusRun; socket.kusRun = null;
        if (!socket.username || !run || !data || Number(data.stage) !== run.stage) return reply({ success: false, message: 'Yarış kaydı bulunamadı.' });
        if (!data.won) return reply({ success: true, added: 0 });
        const idx = run.stage, elapsed = (Date.now() - run.t) / 1000;
        if (elapsed < KUS_MIN_TIME[idx] * MIN_TIME_SLACK) return reply({ success: false, message: 'Süre geçersiz, puan verilmedi.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            const cleared = u.kusCleared || 0;
            if (idx > cleared) return reply({ success: false });
            const firstWin = idx === cleared;
            let give = firstWin ? KUS_FIRST[idx] : KUS_REPEAT[idx];
            if (!firstWin) {   // tekrar galibiyet: saatlik tavan (ilk galibiyetler tavana takılmaz)
                const now = Date.now(), rec = kusHour[socket.username] && now - kusHour[socket.username].t < 3600000 ? kusHour[socket.username] : { t: now, total: 0 };
                give = Math.max(0, Math.min(give, KUS_REPEAT_HOURLY - rec.total));
                rec.total += give; kusHour[socket.username] = rec;
            }
            const upd = { $max: { kusCleared: idx + 1 } };
            if (give > 0) upd.$inc = { points: give };
            await UserSession.updateOne({ username: socket.username }, upd);
            broadcastActiveUsers();
            reply({ success: true, added: give, firstWin: firstWin, cleared: Math.max(cleared, idx + 1),
                    message: give === 0 ? 'Bu saatlik tekrar-puan tavanı doldu. İlk kez yendiğin rakiplerden puan gelmeye devam eder.' : '' });
        } catch (err) { console.error('kus_finish hatası:', err); reply({ success: false }); }
    });

    // 🔧 ARAÇ MODİFİYE: liste ve satın alma
    socket.on('mods_get', async (cb) => {
        if (typeof cb !== 'function') return;
        if (!socket.username) return cb({ success: false, message: 'Giriş yapmamışsın.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return cb({ success: false });
            cb({ success: true, points: u.points, mods: modsMap(u.carMods), parts: MOD_PARTS });
        } catch (err) { console.error('mods_get hatası:', err); cb({ success: false }); }
    });
    socket.on('mod_buy', async (data, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        const car = data && String(data.car), part = data && String(data.part);
        if (!/^[a-z0-9_]{2,32}$/.test(car || '') || !MOD_PARTS[part]) return reply({ success: false, message: 'Geçersiz parça.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            const cur = ((modsMap(u.carMods)[car] || {})[part]) || 0;
            if (cur >= 3) return reply({ success: false, message: 'Bu parça zaten son seviyede.' });
            const cost = MOD_PARTS[part].cost[cur], nxt = car + ':' + part + ':' + (cur + 1), prev = cur > 0 ? car + ':' + part + ':' + cur : null;
            const filter = { username: socket.username, points: { $gte: cost }, carMods: { $ne: nxt } };
            if (prev) filter.$and = [{ carMods: prev }];
            const r = await UserSession.findOneAndUpdate(filter, { $inc: { points: -cost }, $push: { carMods: nxt } }, { new: true });
            if (!r) return reply({ success: false, message: 'Yetersiz puan kanka!' });
            broadcastActiveUsers();
            reply({ success: true, points: r.points, mods: modsMap(r.carMods), level: cur + 1 });
        } catch (err) { console.error('mod_buy hatası:', err); reply({ success: false }); }
    });

    // 🎪 Etkinlik bilgisi
    socket.on('event_status', (cb) => { if (typeof cb === 'function') cb(eventState()); });

    // 🛒 GİZLİ MAĞAZA: liste
    socket.on('shop_list', async (a, b) => {
        const cb = typeof a === 'function' ? a : b;
        if (typeof cb !== 'function') return;
        const market = !!(a && typeof a === 'object' && a.scope === 'market');   // ARKA PLAN MARKETİ ayrı liste, gizli mağaza ayrı
        if (!socket.username) return cb({ success: false, message: 'Giriş yapmamışsın.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return cb({ success: false });
            const owned = u.ownedItems || [], ev = eventState();
            const items = SHOP_ITEMS
                .filter(it => !!it.market === market)
                .filter(it => owned.includes(it.id) || (!it.reward && (!it.event || (ev.active && ev.id === it.event))))
                .map(it => ({ id: it.id, name: it.name, price: Math.max(0, Math.floor(Number(it.price))), css: it.css || '', file: it.file || '',
                              event: it.event || '', owned: owned.includes(it.id), equipped: u.equippedBg === it.id }));
            cb({ success: true, points: u.points, equipped: u.equippedBg || '', event: ev, items: items });
        } catch (err) { console.error('shop_list hatası:', err); cb({ success: false }); }
    });

    // 🛒 GİZLİ MAĞAZA: satın al (puan düşme ve eşya ekleme tek işlemde, çift tıklamada iki kere almaz)
    socket.on('shop_buy', async (id, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        const it = SHOP_ITEMS.find(x => x.id === id);
        if (!it || it.reward) return reply({ success: false, message: 'Böyle bir eşya yok.' });
        const ev = eventState();
        if (it.event && !(ev.active && ev.id === it.event)) return reply({ success: false, message: 'Bu eşya sadece etkinlikte satılır.' });
        const price = Math.max(0, Math.floor(Number(it.price)));
        try {
            const r = await UserSession.findOneAndUpdate(
                { username: socket.username, points: { $gte: price }, ownedItems: { $ne: it.id } },
                { $inc: { points: -price }, $push: { ownedItems: it.id } },
                { new: true }
            );
            if (!r) {
                const u = await UserSession.findOne({ username: socket.username });
                if (u && (u.ownedItems || []).includes(it.id)) return reply({ success: false, message: 'Bu eşyaya zaten sahipsin.' });
                return reply({ success: false, message: 'Yetersiz puan kanka!' });
            }
            broadcastActiveUsers();
            reply({ success: true, points: r.points });
        } catch (err) { console.error('shop_buy hatası:', err); reply({ success: false }); }
    });

    // 🛒 GİZLİ MAĞAZA: arka planı seç ('' = varsayılana dön)
    socket.on('shop_equip', async (id, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            if (!id) { u.equippedBg = ''; await u.save(); return reply({ success: true, equipped: '', css: '', file: '' }); }
            const it = SHOP_ITEMS.find(x => x.id === id);
            if (!it || !(u.ownedItems || []).includes(id)) return reply({ success: false, message: 'Bu eşyaya sahip değilsin.' });
            u.equippedBg = id; await u.save();
            reply({ success: true, equipped: id, css: it.css || '', file: it.file || '' });
        } catch (err) { console.error('shop_equip hatası:', err); reply({ success: false }); }
    });

    // 🎁 GÜNLÜK GİRİŞ ÖDÜLÜ: durum
    socket.on('daily_status', async (cb) => {
        if (typeof cb !== 'function') return;
        if (!socket.username) return cb({ success: false, message: 'Giriş yapmamışsın.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return cb({ success: false });
            const today = trDay();
            const claimedToday = u.lastDaily === today;
            let streak = u.streak || 0;
            if (!claimedToday && u.lastDaily && dayDiff(u.lastDaily, today) > 1) streak = 0;
            cb({ success: true, rewards: DAILY_REWARDS, streak: streak, claimedToday: claimedToday,
                 nextIndex: claimedToday ? null : streak % DAILY_REWARDS.length, points: u.points });
        } catch (err) { console.error('daily_status hatası:', err); cb({ success: false }); }
    });

    // 🎁 GÜNLÜK GİRİŞ ÖDÜLÜ: al (günde 1 kez, sunucu tarihine göre)
    socket.on('daily_claim', async (cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        try {
            const u0 = await UserSession.findOne({ username: socket.username });
            if (!u0) return reply({ success: false });
            const today = trDay();
            if (u0.lastDaily === today) return reply({ success: false, message: 'Bugünün ödülünü zaten aldın!' });
            const newStreak = (u0.lastDaily && dayDiff(u0.lastDaily, today) === 1) ? (u0.streak || 0) + 1 : 1;
            const idx = (newStreak - 1) % DAILY_REWARDS.length;
            const reward = DAILY_REWARDS[idx];
            const r = await UserSession.findOneAndUpdate(
                { username: socket.username, lastDaily: { $ne: today } },
                { $set: { lastDaily: today, streak: newStreak }, $inc: { points: reward } },
                { new: true }
            );
            if (!r) return reply({ success: false, message: 'Bugünün ödülünü zaten aldın!' });
            broadcastActiveUsers();
            reply({ success: true, reward: reward, index: idx, streak: newStreak, points: r.points });
        } catch (err) { console.error('daily_claim hatası:', err); reply({ success: false }); }
    });

    socket.on('switch_room', async (newRoomId) => {
        if (socket.currentRoom) {
            socket.leave(socket.currentRoom);
        }
        socket.join(newRoomId);
        socket.currentRoom = newRoomId;

        try {
            const roomMessages = await Message.find({ roomId: newRoomId }).sort({ timestamp: 1 }).limit(100);
            socket.emit('room_history', roomMessages);
        } catch (err) {
            console.error('Oda geçmişi çekilemedi:', err);
        }
    });

    socket.on('create_group', async (groupName, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Önce giriş yapmalısın.' });
        const name = String(groupName || '').replace(/\s+/g, ' ').trim().slice(0, 30);
        if (name.length < 2) return reply({ success: false, message: 'Grup adı en az 2 harf olmalı.' });
        const now = Date.now();
        if (now - (groupRate[socket.username] || 0) < 5000) return reply({ success: false, message: 'Biraz yavaş kanka, birkaç saniye bekle.' });
        try {
            if ((await Group.countDocuments()) >= 40) return reply({ success: false, message: 'En fazla 40 grup olabilir, önce eskileri silin.' });
            const exists = await Group.findOne({ name: name });
            if (exists) return reply({ success: false, message: 'Bu isimde bir grup zaten var.' });
            groupRate[socket.username] = now;
            const gId = 'group-' + now + '-' + Math.floor(Math.random() * 1000);
            const newGroup = new Group({ roomId: gId, name: name, owner: socket.username });
            await newGroup.save();
            await broadcastGroups();
            reply({ success: true, roomId: gId, name: name });
        } catch (err) {
            console.error('Grup oluşturulamadı:', err);
            reply({ success: false, message: 'Grup kurulamadı, tekrar dene.' });
        }
    });

    socket.on('delete_group', async (roomId) => {
        if (!socket.username || typeof roomId !== 'string') return;
        try {
            const g = await Group.findOne({ roomId: roomId });
            if (!g) return;
            // grubu kuran kişi veya yönetici silebilir
            if (!(groupSettings.admins.includes(socket.username) || (g.owner && g.owner === socket.username))) return;
            await Group.deleteOne({ roomId: roomId });
            await Message.deleteMany({ roomId: roomId });
            await broadcastGroups();
            io.to(roomId).emit('group_deleted', 'global');
        } catch (err) {
            console.error('Grup silinemedi:', err);
        }
    });

    socket.on('update_avatar', async (avatarUrl) => {
        if (socket.username) {
            try {
                await UserSession.updateOne({ username: socket.username }, { avatar: avatarUrl });
                broadcastActiveUsers();
            } catch (err) {
                console.error('Avatar güncellenemedi:', err);
            }
        }
    });

    socket.on('change_group_icon', async (newUrl) => {
        if (groupSettings.admins.includes(socket.username)) {
            groupSettings.icon = newUrl;
            await Settings.updateOne({ type: 'global' }, { icon: newUrl });
            io.emit('group_settings', groupSettings);
        }
    });

    socket.on('claim_admin', async (pin) => {
        if (ADMIN_PIN && pin === ADMIN_PIN && socket.username) {
            if (!groupSettings.admins.includes(socket.username)) {
                groupSettings.admins.push(socket.username);
                await Settings.updateOne({ type: 'global' }, { admins: groupSettings.admins });
                io.emit('group_settings', groupSettings);
            }
        }
    });

    socket.on('make_admin', async (targetUser) => {
        if (groupSettings.admins.includes(socket.username) && !groupSettings.admins.includes(targetUser)) {
            groupSettings.admins.push(targetUser);
            await Settings.updateOne({ type: 'global' }, { admins: groupSettings.admins });
            io.emit('group_settings', groupSettings);
        }
    });

    socket.on('toggle_pin', async (msgId) => {
        if (groupSettings.admins.includes(socket.username)) {
            try {
                const msg = await Message.findById(msgId);
                if (msg) {
                    msg.pinned = !msg.pinned;
                    await msg.save();
                    io.to(msg.roomId).emit('pinned_updated', msg);
                }
            } catch (err) {
                console.error('Sabitleme hatası:', err);
            }
        }
    });

    socket.on('delete_message', async (msgId) => {
        if (groupSettings.admins.includes(socket.username)) {
            try {
                const msg = await Message.findById(msgId);
                if (msg) {
                    const targetRoom = msg.roomId;
                    await Message.deleteOne({ _id: msgId });
                    io.to(targetRoom).emit('message_deleted', msgId);
                }
            } catch (err) {
                console.error('Mesaj silinemedi:', err);
            }
        }
    });

    socket.on('chat message', async (data) => {
        try {
            // 👑 Admin komutu: /puan KullanıcıAdı Miktar YöneticiPIN  (mesaj olarak yayınlanmaz, sunucuda kalır)
            if (typeof data.text === 'string' && /^\/puan(\s|$)/.test(data.text)) {
                const say = (m) => socket.emit('admin_msg', m);
                try {
                    if (!ADMIN_PIN) return say('Sunucuda ADMIN_PIN ayarlı değil (Render > Environment).');
                    if (!socket.username || !groupSettings.admins.includes(socket.username)) return say('Yönetici değilsin. Önce Grup Bilgisi > Yönetici Şifresi ile yönetici ol.');
                    const parts = data.text.trim().split(/\s+/);
                    if (parts.length < 4) return say('Kullanım: /puan KullanıcıAdı Miktar YöneticiPIN');
                    const pin = parts[parts.length - 1];
                    const amount = parseInt(parts[parts.length - 2], 10);
                    const target = parts.slice(1, -2).join(' ');
                    if (pin !== ADMIN_PIN) return say('Komutun sonundaki yönetici şifresi yanlış.');
                    if (!target || !Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100000) return say('Miktar geçersiz (0 olamaz, en fazla 100000).');
                    let tUser = await UserSession.findOne({ username: target });
                    if (!tUser) {   // büyük/küçük harf farkını da dene
                        const esc = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        tUser = await UserSession.findOne({ username: new RegExp('^' + esc + '$', 'i') });
                    }
                    if (!tUser) return say('"' + target + '" adında kullanıcı bulunamadı.');
                    const np = Math.max(0, (tUser.points || 0) + amount);
                    await UserSession.updateOne({ username: tUser.username }, { $set: { points: np } });
                    broadcastActiveUsers();
                    say(tUser.username + ' kullanıcısına ' + amount + ' puan işlendi. Yeni puanı: ' + np);
                } catch (err) { console.error('/puan hatası:', err); say('Sunucu hatası: ' + err.message); }
                return;
            }
            const cleanUser = data.user ? data.user.trim() : '';
            const userSession = await UserSession.findOne({ username: cleanUser });
            const userAvatar = userSession ? userSession.avatar : '';
            const targetRoom = data.roomId || socket.currentRoom || 'global';

            const newMessage = new Message({
                user: cleanUser,
                text: data.text,
                avatar: userAvatar,
                replyTo: data.replyTo || null,
                audioBase64: data.audioBase64 || null,
                isBattle: data.isBattle || false,
                roomId: targetRoom, 
                pinned: false
            });
            await newMessage.save();

            io.to(targetRoom).emit('chat message', newMessage);
        } catch (err) {
            console.error('Mesaj kaydedilemedi:', err);
        }
    });

    socket.on('disconnect', async () => {
        if (socket.username) {
            await UserSession.updateOne({ username: socket.username }, { socketId: 'offline' });
            broadcastActiveUsers();
        }
    });
});

setInterval(async () => {
    try {
        const fourDaysAgo = new Date(Date.now() - (4 * 24 * 60 * 60 * 1000));
        const result = await Message.deleteMany({ timestamp: { $lt: fourDaysAgo }, pinned: false });
        if (result.deletedCount > 0) {
            console.log(`Otomatik Temizlik: ${result.deletedCount} adet eski mesaj silindi! 🧹`);
        }
    } catch (err) {
        console.error('Otomatik temizleme hatası:', err);
    }
}, 60 * 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Sunucu ayakta! Port: ${PORT}`);
});
