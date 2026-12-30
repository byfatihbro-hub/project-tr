'use strict';
// MAGI // Moderatör paneli sunucu tarafı.
// Ban, mute, şikayet listesi ve grup durdurma/kapatma. server.js içinden tek satırla bağlanır.
// Mevcut moderation.js'e dokunmaz: onun isBanned/check/checkQuick fonksiyonlarını sarmalar.
const crypto = require('crypto');

module.exports = function (ctx) {
    const { app, io, mongoose, express, MOD, Group, getAdmins, ADMIN_PIN, botPost, botWhisper, BOT, Message } = ctx;
    const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();
    const S = mongoose.Schema;
    const Ban = mongoose.models.MagiBan || mongoose.model('MagiBan', new S({ user: String, until: Number, reason: String, ips: [String], at: { type: Number, default: Date.now } }));
    const Mute = mongoose.models.MagiMute || mongoose.model('MagiMute', new S({ user: String, until: Number, at: { type: Number, default: Date.now } }));
    const Rep = mongoose.models.MagiReport || mongoose.model('MagiReport', new S({ rid: Number, user: String, reason: String, msg: String, room: String, by: [String], n: Number, at: Number, status: { type: String, default: 'open' } }));
    const Paused = mongoose.models.MagiPaused || mongoose.model('MagiPaused', new S({ room: String }));

    const bans = new Map();      // küçük harfli ad -> { until, ips }
    const ipBans = new Map();    // ip -> until (0 = kalıcı)
    const mutes = new Map();     // küçük harfli ad -> until
    const paused = new Set();    // oda anahtarı
    const lastIp = new Map();    // küçük harfli ad -> son ip
    let ridSeq = 1000;

    const isAdmin = (name) => { const k = lc(name); return !!k && (getAdmins() || []).some((a) => lc(a) === k); };
    const ipOf = (socket) => {
        try {
            const xf = socket.handshake.headers['x-forwarded-for'];
            return String((xf ? String(xf).split(',')[0] : socket.handshake.address) || '').trim();
        } catch (e) { return ''; }
    };
    const alive = (until) => !until || until > Date.now();
    const fmt = (ms) => { const m = Math.ceil(ms / 60000); return m < 60 ? m + ' dk' : m < 2880 ? Math.ceil(m / 60) + ' sa' : Math.ceil(m / 1440) + ' gün'; };

    async function load() {
        try {
            (await Ban.find()).forEach((b) => { if (alive(b.until)) { bans.set(lc(b.user), { until: b.until || 0, ips: b.ips || [], reason: b.reason || '' }); (b.ips || []).forEach((ip) => ipBans.set(ip, b.until || 0)); } });
            (await Mute.find()).forEach((m) => { if (alive(m.until)) mutes.set(lc(m.user), m.until); });
            (await Paused.find()).forEach((p) => paused.add(p.room));
            const last = await Rep.findOne().sort({ rid: -1 }).lean();
            if (last && last.rid) ridSeq = last.rid;
            console.log('[MAGI] yüklendi: ban ' + bans.size + ', mute ' + mutes.size + ', durdurulan grup ' + paused.size);
        } catch (e) { console.error('[MAGI] yükleme hatası:', e.message); }
    }
    if (mongoose.connection.readyState === 1) load(); else mongoose.connection.once('open', load);

    const banned = (name) => { const k = lc(name); const b = bans.get(k); if (!b) return false; if (!alive(b.until)) { bans.delete(k); Ban.deleteOne({ user: k }).catch(() => {}); return false; } return true; };
    const muteLeft = (name) => { const k = lc(name); const u = mutes.get(k); if (!u) return 0; if (u <= Date.now()) { mutes.delete(k); Mute.deleteOne({ user: k }).catch(() => {}); return 0; } return u - Date.now(); };
    const whisper = (socket, text) => { try { botWhisper(socket, BOT.mod, text); } catch (e) {} };

    // ---- mevcut moderasyon fonksiyonlarını sarmala ----
    if (MOD) {
        const o = { isBanned: MOD.isBanned && MOD.isBanned.bind(MOD), check: MOD.check && MOD.check.bind(MOD), checkQuick: MOD.checkQuick && MOD.checkQuick.bind(MOD), secLog: MOD.secLog && MOD.secLog.bind(MOD) };
        if (o.isBanned) MOD.isBanned = async (u) => (banned(u) ? true : o.isBanned(u));
        if (o.check) MOD.check = async (socket, user, text, room) => {
            const u = socket.username || user;
            if (!isAdmin(u)) {
                const m = muteLeft(u);
                if (m > 0) { whisper(socket, 'Susturuldun. ' + fmt(m) + ' sonra yazabilirsin.'); return false; }
                if (paused.has(room)) { whisper(socket, 'Bu grup yönetici tarafından durduruldu.'); return false; }
            }
            return o.check(socket, user, text, room);
        };
        if (o.checkQuick) MOD.checkQuick = async (socket, t) => {
            if (socket.username && !isAdmin(socket.username)) { const m = muteLeft(socket.username); if (m > 0) { whisper(socket, 'Susturuldun. ' + fmt(m) + ' sonra yazabilirsin.'); return false; } }
            return o.checkQuick(socket, t);
        };
        if (o.secLog) MOD.secLog = function (type, socket, name) {
            try { if (type === 'login' && name) lastIp.set(lc(name), ipOf(socket)); } catch (e) {}
            return o.secLog.apply(null, arguments);
        };
    }
    // IP banı: bağlantı aşamasında kes
    io.use((socket, next) => {
        const ip = ipOf(socket);
        if (ip && ipBans.has(ip)) { const u = ipBans.get(ip); if (alive(u)) return next(new Error('banned')); ipBans.delete(ip); }
        next();
    });

    function kickUser(name, message) {
        const k = lc(name);
        for (const s of io.sockets.sockets.values()) {
            if (lc(s.username) === k) { try { s.emit('banned_notice', { message }); s.emit('magi_banned', { message }); s.disconnect(true); } catch (e) {} }
        }
    }
    function ipsOfUser(name) {
        const k = lc(name), out = new Set();
        for (const s of io.sockets.sockets.values()) if (lc(s.username) === k) { const ip = ipOf(s); if (ip) out.add(ip); }
        if (lastIp.get(k)) out.add(lastIp.get(k));
        return [...out];
    }

    // ---- şikayet (istemciden) ----
    async function addReport(p) {
        const user = String(p.user || '').trim().slice(0, 40), by = String(p.by || '').trim().slice(0, 40);
        if (!user || isAdmin(user) || lc(user) === lc(by)) return null;
        const reason = String(p.reason || 'Şikayet').slice(0, 80), msg = String(p.msg || '').slice(0, 200), room = String(p.room || '').slice(0, 80);
        let r = await Rep.findOne({ user: new RegExp('^' + user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i'), status: 'open' });
        if (r) { if (by && !r.by.map(lc).includes(lc(by))) r.by.push(by); r.n = Math.max(r.by.length, 1); r.reason = reason; if (msg) r.msg = msg; r.at = Date.now(); await r.save(); return r; }
        r = new Rep({ rid: ++ridSeq, user, reason, msg, room, by: by ? [by] : [], n: 1, at: Date.now(), status: 'open' });
        await r.save(); return r;
    }
    const lastRep = new WeakMap();
    io.on('connection', (socket) => {
        // Mevcut "Raporla" menüsü (report_message) -> MAGI listesi. Cevabı moderation.js verir, burada cb yok.
        const RLAB = { hakaret: 'Hakaret / taciz', tehdit: 'Tehdit / şantaj', cinsel: 'Cinsel içerik / taciz', cocuk: 'Çocuk güvenliği', uyusturucu: 'Uyuşturucu', spam: 'Spam / dolandırıcılık', kisisel: 'Kişisel bilgi paylaşımı', diger: 'Diğer' };
        socket.on('report_message', async (d) => {
            try {
                if (!socket.username || !d || !d.msgId || !Message) return;
                const m = await Message.findById(String(d.msgId)).lean();
                if (!m) return;
                await addReport({ user: m.username || m.user || m.sender, reason: RLAB[d.reason] || String(d.reason || 'Şikayet'), msg: m.text || m.message || m.content || '', room: m.roomId || m.room || socket.currentRoom, by: socket.username });
            } catch (e) {}
        });
        socket.on('magi_report', async (d, cb) => {
            try {
                if (!socket.username || !d || typeof d !== 'object') return typeof cb === 'function' && cb({ ok: false });
                const now = Date.now(); if (now - (lastRep.get(socket) || 0) < 8000) return typeof cb === 'function' && cb({ ok: false, error: 'yavaş' });
                lastRep.set(socket, now);
                const r = await addReport({ user: d.user, reason: d.reason, msg: d.text, room: d.room || socket.currentRoom, by: socket.username });
                if (typeof cb === 'function') cb({ ok: !!r });
            } catch (e) { if (typeof cb === 'function') cb({ ok: false }); }
        });
    });

    // ---- gruplar ----
    async function listGroups() {
        const names = {}; try { (await Group.find().lean()).forEach((g) => { names[g.roomId] = g.name; }); } catch (e) {}
        const out = [], seen = new Set();
        const add = (key, size) => {
            if (seen.has(key)) return; seen.add(key);
            let type = 'chat', name = names[key] || key;
            if (key === 'global') name = 'Genel Sohbet';
            else if (key.indexOf('voice:') === 0) { type = 'voice'; name = 'Ses: ' + key.slice(6); }
            else if (key.indexOf('d3_') === 0) { type = 'game'; name = '3D: ' + key.slice(3); }
            else if (!names[key]) return;     // bilinmeyen odalar listelenmez
            out.push({ id: key, name, type, members: size, paused: paused.has(key), at: Date.now() });
        };
        for (const [key, set] of io.sockets.adapter.rooms) { if (io.sockets.sockets.has(key)) continue; add(key, set.size); }
        paused.forEach((k) => add(k, 0));
        return out.sort((a, b) => b.members - a.members);
    }
    function membersOf(room) { const set = io.sockets.adapter.rooms.get(room); const out = []; if (set) for (const id of set) { const s = io.sockets.sockets.get(id); if (s) out.push(s); } return out; }
    const persistPaused = async (room, on) => { try { if (on) await Paused.updateOne({ room }, { $set: { room } }, { upsert: true }); else await Paused.deleteOne({ room }); } catch (e) {} };
    async function groupAction(room, action) {
        room = String(room || '').slice(0, 120);
        if (action === 'pause') {
            paused.add(room); await persistPaused(room, true);
            if (room.indexOf('voice:') !== 0 && room.indexOf('d3_') !== 0) botPost(room, BOT.mod, '⏸️ Bu grup yönetici tarafından durduruldu.');
            io.to(room).emit('magi_notice', { room, text: 'Bu grup yönetici tarafından durduruldu.', paused: true });
        } else if (action === 'resume') {
            paused.delete(room); await persistPaused(room, false);
            if (room.indexOf('voice:') !== 0 && room.indexOf('d3_') !== 0) botPost(room, BOT.mod, '▶️ Grup yeniden açıldı.');
            io.to(room).emit('magi_notice', { room, text: 'Grup yeniden açıldı.', paused: false });
        } else if (action === 'close') {
            if (room === 'global') return false;
            const isChat = room.indexOf('voice:') !== 0 && room.indexOf('d3_') !== 0;
            for (const s of membersOf(room)) {
                try {
                    s.leave(room);
                    if (isChat) { s.currentRoom = 'global'; s.join('global'); s.emit('group_deleted', 'global'); }
                    s.emit('magi_notice', { room, text: 'Bu oda yönetici tarafından kapatıldı.', closed: true });
                } catch (e) {}
            }
            paused.delete(room); await persistPaused(room, false);
        } else return false;
        return true;
    }

    // ---- HTTP: /api/mod/* ----
    const router = express.Router();
    const fails = new Map();
    router.use(express.json({ limit: '20kb' }));
    router.use((req, res, next) => {
        if (!ADMIN_PIN) return res.status(503).json({ error: 'ADMIN_PIN tanımlı değil' });
        const ip = req.ip || '?', f = fails.get(ip) || { n: 0, t: 0 };
        if (Date.now() - f.t > 600000) f.n = 0;
        if (f.n >= 8) return res.status(429).json({ error: 'çok deneme' });
        const a = Buffer.from(String(req.get('x-admin-pin') || '')), b = Buffer.from(String(ADMIN_PIN));
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { f.n++; f.t = Date.now(); fails.set(ip, f); return res.status(401).json({ error: 'pin' }); }
        fails.delete(ip); next();
    });
    const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { console.error('[MAGI] hata:', e.message); res.status(500).json({ error: 'sunucu' }); } };

    router.get('/reports', wrap(async (req, res) => {
        const rows = await Rep.find({ status: 'open' }).sort({ n: -1, at: -1 }).limit(100).lean();
        res.json({ reports: rows.map((r) => ({ id: r.rid, user: r.user, reason: r.reason, msg: r.msg, by: (r.n || 1) + ' kişi', n: r.n || 1, at: r.at })) });
    }));
    router.post('/action', wrap(async (req, res) => {
        const b = req.body || {}, user = String(b.user || '').trim().slice(0, 40), act = String(b.action || '');
        if (!user || !['ban', 'mute', 'dismiss'].includes(act)) return res.status(400).json({ error: 'geçersiz' });
        if (act !== 'dismiss' && isAdmin(user)) return res.status(400).json({ error: 'yöneticiye işlem yapılamaz' });
        const hours = Math.max(0, Math.min(24 * 365, Number(b.hours) || 0)), k = lc(user);
        if (act === 'ban') {
            const until = hours > 0 ? Date.now() + hours * 3600000 : 0, ips = b.ip ? ipsOfUser(user) : [];
            bans.set(k, { until, ips, reason: String(b.reason || '') });
            await Ban.updateOne({ user: k }, { $set: { user: k, until, ips, reason: String(b.reason || ''), at: Date.now() } }, { upsert: true });
            ips.forEach((ip) => ipBans.set(ip, until));
            kickUser(user, 'Bu hesap kapatıldı.');
        } else if (act === 'mute') {
            const until = Date.now() + (hours > 0 ? hours : 24 * 30) * 3600000;
            mutes.set(k, until); await Mute.updateOne({ user: k }, { $set: { user: k, until, at: Date.now() } }, { upsert: true });
            for (const s of io.sockets.sockets.values()) if (lc(s.username) === k) whisper(s, 'Yönetici seni susturdu (' + fmt(until - Date.now()) + ').');
        }
        const q = b.id ? { rid: Number(b.id) } : { user: new RegExp('^' + user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i'), status: 'open' };
        await Rep.updateMany(q, { $set: { status: 'done' } });
        res.json({ ok: true });
    }));
    router.get('/bans', wrap(async (req, res) => {
        const out = [];
        bans.forEach((v, k) => { if (alive(v.until)) out.push({ user: k, type: 'ban', until: v.until, ips: (v.ips || []).length }); });
        mutes.forEach((u, k) => { if (alive(u)) out.push({ user: k, type: 'mute', until: u }); });
        res.json({ bans: out });
    }));
    router.post('/unban', wrap(async (req, res) => {
        const k = lc(req.body && req.body.user), type = req.body && req.body.type;
        if (!k) return res.status(400).json({ error: 'geçersiz' });
        if (type === 'mute') { mutes.delete(k); await Mute.deleteOne({ user: k }); }
        else { const b = bans.get(k); if (b) (b.ips || []).forEach((ip) => ipBans.delete(ip)); bans.delete(k); await Ban.deleteOne({ user: k }); }
        res.json({ ok: true });
    }));
    router.get('/groups', wrap(async (req, res) => { res.json({ groups: await listGroups() }); }));
    router.post('/group', wrap(async (req, res) => {
        const ok = await groupAction(req.body && req.body.id, String((req.body && req.body.action) || ''));
        res.status(ok ? 200 : 400).json({ ok });
    }));
    router.post('/group-all', wrap(async (req, res) => {
        const action = String((req.body && req.body.action) || '');
        if (!['pause', 'resume'].includes(action)) return res.status(400).json({ error: 'geçersiz' });
        const list = await listGroups();
        for (const g of list) { if ((action === 'pause') !== g.paused) await groupAction(g.id, action); }
        res.json({ ok: true, n: list.length });
    }));
    app.use('/api/mod', router);

    return { addReport, listGroups, isBanned: banned, muteLeft };
};
