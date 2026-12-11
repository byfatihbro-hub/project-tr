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
    tougeCleared: { type: Number, default: 0 }    // Kış Touge'da yenilen rakip sayısı (sunucuda tutulur)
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
const TOUGE_REWARD = [2, 3, 4, 6, 8, 12];                // rakip sırasına göre
const TOUGE_MIN_TIME = [34, 38, 40, 42, 44, 46];         // saniye: bundan hızlı bitiş = hile sayılır
const DAILY_POINT_LIMIT = 40;                            // oyundan günde en fazla kazanılabilecek puan
const dailyPts = {};
const trDay = (d) => (d || new Date()).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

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
            callback({ success: true, points: user.points, inventory: user.inventory, tougeCleared: user.tougeCleared || 0, streak: user.streak || 0 });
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

    // 🏁 KIŞ TOUGE: yarış başlangıcı (sunucu süreyi ölçer)
    socket.on('touge_start', async (stage, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        if (!socket.username) return reply({ success: false, message: 'Giriş yapmamışsın.' });
        stage = Math.floor(Number(stage));
        if (!Number.isInteger(stage) || stage < 0 || stage >= TOUGE_REWARD.length) return reply({ success: false });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            const cleared = u.tougeCleared || 0;
            if (stage > cleared) return reply({ success: false, cleared: cleared, message: 'Bu rakibin kilidi henüz açılmadı.' });
            socket.tougeRun = { stage: stage, t: Date.now() };
            reply({ success: true, cleared: cleared });
        } catch (err) { console.error('touge_start hatası:', err); reply({ success: false }); }
    });

    // 🏁 KIŞ TOUGE: yarış bitişi (puanı sunucu hesaplar, istemci sadece "kazandım" der)
    socket.on('touge_finish', async (data, cb) => {
        const reply = (o) => { if (typeof cb === 'function') cb(o); };
        const run = socket.tougeRun; socket.tougeRun = null;
        if (!socket.username || !run || !data || Number(data.stage) !== run.stage) return reply({ success: false, message: 'Yarış kaydı bulunamadı.' });
        if (!data.won) return reply({ success: true, added: 0 });
        const elapsed = (Date.now() - run.t) / 1000;
        if (elapsed < TOUGE_MIN_TIME[run.stage]) return reply({ success: false, message: 'Süre geçersiz, puan verilmedi.' });
        try {
            const u = await UserSession.findOne({ username: socket.username });
            if (!u) return reply({ success: false });
            const cleared = u.tougeCleared || 0;
            if (run.stage > cleared) return reply({ success: false });
            const firstWin = run.stage === cleared;
            let reward = TOUGE_REWARD[run.stage];
            reward = firstWin ? reward + 3 : Math.ceil(reward / 2);
            const day = trDay();
            const rec = dailyPts[socket.username] && dailyPts[socket.username].day === day ? dailyPts[socket.username] : { day: day, total: 0 };
            const left = DAILY_POINT_LIMIT - rec.total;
            const give = Math.max(0, Math.min(reward, left));
            const upd = { $max: { tougeCleared: run.stage + 1 } };
            if (give > 0) upd.$inc = { points: give };
            await UserSession.updateOne({ username: socket.username }, upd);
            rec.total += give; dailyPts[socket.username] = rec;
            broadcastActiveUsers();
            reply({ success: true, added: give, left: DAILY_POINT_LIMIT - rec.total, firstWin: firstWin, cleared: Math.max(cleared, run.stage + 1),
                    message: give === 0 ? 'Bugünkü oyun puanı limitin doldu, yarın tekrar gel!' : '' });
        } catch (err) { console.error('touge_finish hatası:', err); reply({ success: false }); }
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

    socket.on('create_group', async (groupName) => {
        if (!groupName || groupName.trim() === '') return;
        const gId = 'group-' + Date.now();
        try {
            const newGroup = new Group({ roomId: gId, name: groupName.trim() });
            await newGroup.save();
            broadcastGroups();
        } catch (err) {
            console.error('Grup oluşturulamadı:', err);
        }
    });

    socket.on('delete_group', async (roomId) => {
        if (groupSettings.admins.includes(socket.username)) {
            try {
                await Group.deleteOne({ roomId: roomId });
                await Message.deleteMany({ roomId: roomId }); 
                broadcastGroups();
                io.to(roomId).emit('group_deleted', 'global'); 
            } catch (err) {
                console.error('Grup silinemedi:', err);
            }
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
            if (typeof data.text === 'string' && data.text.startsWith('/puan ')) {
                if (ADMIN_PIN && socket.username && groupSettings.admins.includes(socket.username)) {
                    const parts = data.text.trim().split(/\s+/);
                    const pin = parts[parts.length - 1];
                    const amount = parseInt(parts[parts.length - 2], 10);
                    const target = parts.slice(1, -2).join(' ');
                    if (pin === ADMIN_PIN && target && Number.isFinite(amount) && amount !== 0 && Math.abs(amount) <= 100000) {
                        const tUser = await UserSession.findOne({ username: target });
                        if (tUser) {
                            tUser.points = Math.max(0, tUser.points + amount);
                            await tUser.save();
                            broadcastActiveUsers();
                        }
                    }
                }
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
