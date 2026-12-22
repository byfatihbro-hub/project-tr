'use strict';
// ============================================================================
//  PROJECT-TR  —  Moderasyon + Güvenlik modülü  (sunucu tarafı, API'siz, ücretsiz)
//  * Normal sohbet mesajları HİÇBİR dış (LLM/ücretli) servise gönderilmez.
//  * Otomatik sistem "suç kararı" vermez: sadece mesajı engeller/gizler ve insan incelemesine yollar.
//  * Başarısız olursa (hata) mesaj YAYINLANMAZ (fail-closed).
// ============================================================================
const crypto = require('crypto');

// ---------------------------------------------------------------- yardımcılar
const TR_FOLD = { 'ı': 'i', 'İ': 'i', 'ş': 's', 'Ş': 's', 'ğ': 'g', 'Ğ': 'g', 'ü': 'u', 'Ü': 'u', 'ö': 'o', 'Ö': 'o', 'ç': 'c', 'Ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u' };
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '€': 'e' };
function norm(s) {
    s = String(s || '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');
    s = s.replace(/[ıİşŞğĞüÜöÖçÇâîû]/g, c => TR_FOLD[c] || c).toLowerCase();
    s = s.replace(/[01345$@!€7]/g, (c, off, all) => {            // rakam/leet: sadece harflerin arasındaysa
        const p = all[off - 1] || ' ', n = all[off + 1] || ' ';
        return (/[a-z]/.test(p) || /[a-z]/.test(n)) && !(/\d/.test(p) && /\d/.test(n)) ? LEET[c] : c;
    });
    // "s i k t i r" / "s.i.k.t.i.r" -> "siktir"
    s = s.replace(/(?:^|\s)((?:[a-z][\s.\-_*]){2,}[a-z])(?=\s|$)/g, (m, g) => ' ' + g.replace(/[\s.\-_*]/g, ''));
    s = s.replace(/(.)\1{2,}/g, '$1$1');                          // "amkkkk" -> "amkk"
    return s;
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- sınıflandırıcı
// her desen "katlanmış" (ç->c, ş->s ...) yazılmıştır
const W = (a) => new RegExp('(?:^|[^a-z])(?:' + a.join('|') + ')', 'i');          // kelime başı
const RX = {
    profanityMild: W(['amk', 'aq\\b', 'amq', 'sik(?:ik|tir|er|im|eyim)', 'got(?:\\b|veren|lek)', 'yarak', 'pic\\b', 'mal\\b']),
    profanityHard: W(['orospu', 'oruspu', 'siktir', 'sikerim', 'sikeyim', 'amcik', 'amina', 'pezevenk', 'serefsiz', 'ibne', 'gavat', 'kahpe', 'surtuk', 'pust\\b', 'yavsak', 'haysiyetsiz', 'gotveren', 'itoglu', 'it oglu', 'dangalak']),
    family: /(?:ana|anan|bacin|avrad|karin|kiz)[a-z]*\s*(?:i|ni|ini|yi)?\s*(?:sik|am[ck]|siktir|sikeyim|sikerim)/,
    second: /\b(?:sen|seni|sana|senin|sizin|siz|lan|ulan)\b|@\w+/,
    deathThreat: /(?:seni|sizi|hepinizi|onu|ailenizi|ailenii?)\s*(?:\w+\s){0,2}(?:ol?durur|oldurecegim|oldurcem|oldurmek|gebert\w*|vurur|vuracagim|bicaklar|bicaklayacagim|katlederim|doğrarim|dograrim)|(?:ol?durecegim|geberteceg\w+|kafani\s*kir\w*|gebertirim|oldururum|oldurcem|vuracagim|bicaklayacagim)/,
    findThreat: /(?:evini|adresini|okulunu|isini)\s*(?:biliyorum|buldum|bulacagim|bulurum|biliyoruz)|(?:seni\s*(?:bulur|bulacagim|bulurum|takip ed))/,
    blackmail: /(?:vermezsen|odemezsen|gondermezsen|yapmazsan|atmazsan|yazmazsan)[^.]{0,60}(?:yayar|ifsa|paylas|soyler|gonderir|herkese)|(?:yayarim|ifsa\s*ed(?:eceg|erim)|herkese\s*gonderirim|ailene\s*soylerim)[^.]{0,60}(?:yoksa|aksi halde|vermezsen)|santaj/,
    drugWord: /\b(?:esrar|marihuan|kokain|eroin|ekstazi|mdma|bonzai|bonzay|skunk|metamfetamin|captagon|lsd|uyusturucu|sentetik|hasis|crack\b)/,
    drugSale: /(?:satiyorum|satilik|satarim|satiyoz|temin|ulastiririm|kargo|elden teslim|fiyat|gram\b|ister misin|lazim mi|ozelden|dm at|dm'?den|baglanti|bulabilirim|getiririm|toptan|kapida odeme)/,
    drugEdu: /(?:zarar|bagimlilik|tedavi|yasakt|yasal degil|ceza|operasyon|gozalti|haber|polis|nedir|ne demek|uyari|farkindalik|belgesel|dizi|film|rehabilit|onlem|korun)/,
    sexExplicit: /(?:seks\b|sex\b|nude|ciplak|memelerin|gogus|yatalim|yatagima|sevisel[iı]m|s[ea]ksi|porno|porn\b|vajina|penis|cok guzel (?:gogus|kal))/,
    sexTarget: /(?:\bat\s*(?:sana\s*)?(?:nude|ciplak)|(?:nude|ciplak\w*)\s*(?:foto\w*\s*)?(?:at|gonder)\b|kameray[ai]\s*ac|goster\s*(?:bana|vucud)|yataga)/,
    child: /(?:cocuk|kucuk\s*kiz|kucuk\s*oglan|ufak\s*kiz|ilkokul|ortaokul|lise(?:li)?|\b(?:[5-9]|1[0-7])\s*yasinda|\b(?:[5-9]|1[0-7])\s*yas\b|minik)/,
    grooming: /(?:kimseye\s*soyleme|ailene\s*soyleme|bizim\s*sirrimiz|gizli\s*kalsin|ozel\s*foto|bulusal[iı]m|tanisalim|whatsapp\s*(?:ver|at)|snap\w*\s*(?:ver|at)|hediye\s*(?:alirim|alayim|gondereyim)|fotograf\w*\s*(?:at|gonder))/,
    abuseEdu: /(?:istismar\w*\s*(?:ihbar|bildir|haber|onle)|183\b|alo\s*183|korunma|egitim|farkindalik|haber|mahkeme|ceza\b|uyari|ebeveyn|aile\s*rehber|nasil\s*korun|rapor|sikayet)/,
    spamFraud: /(?:bedava\s*(?:robux|vbucks|hesap|puan|nitro)|free\s*(?:robux|nitro|vbucks)|tikla\s*kazan|cekilis\s*kazandin|hesabini\s*dogrula|sifreni\s*(?:gir|paylas|yaz)|yatirim\s*yap|garanti\s*kazanc|kripto\s*kazan|kazanc\s*garanti|para\s*kazan\w*\s*(?:ev\w*|link)|iban\b|papara\s*no|ozelden\s*iban)/,
    badUrl: /(?:bit\.ly|tinyurl|t\.ly|cutt\.ly|rb\.gy|is\.gd|shorturl|ow\.ly|buff\.ly|grabify|iplogger|ipgrabber|blasze|2no\.co|leancoding|stearncomnunity|steamcomrnunity|discord(?:app)?\.gift|discordgift|free-?nitro|nitro-?free|\.(?:zip|mov|xyz|top|click|gq|tk|ml|cf|ga|work|icu)\b(?:\/|\s|$)|xn--|https?:\/\/\d{1,3}(?:\.\d{1,3}){3})/,
    url: /(?:https?:\/\/|www\.)[^\s]+/g,
    phone: /(?<!\d)(?:\+?90|0)?[\s\-.]?\(?5\d{2}\)?[\s\-.]?\d{3}[\s\-.]?\d{2}[\s\-.]?\d{2}(?!\d)/,
    email: /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/i,
    iban: /\btr\s?\d{2}(?:\s?\d{4}){5}\s?\d{2}\b/i,
    addr: /(?:\b\w+\s+(?:mah|mahallesi)\b.{0,40}\b(?:sok|sokak|cad|caddesi)\b.{0,20}\bno\s*:?\s*\d+)|(?:\bno\s*:?\s*\d+\s*(?:daire|d)\s*:?\s*\d+)/,
    edu: /(?:ne demek|nedir|anlami|ornek|tarihte|tarihi|haber|gazete|dizide|filmde|oyunda|oyundaki|alinti|diyor|demis|dedi ki|kufur etmek|kufur etme|kufur yasak|kufur\w* yasak|hakaret etmek|sozluk|tdk|aciklama|uyari|bildir|rapor|sikayet|ceza\b|kanun)/,
    quote: /["“”'‘’«»][^"“”'‘’«»]{3,}["“”'‘’«»]/
};

function luhn(num) { let s = 0, d = false; for (let i = num.length - 1; i >= 0; i--) { let n = +num[i]; if (d) { n *= 2; if (n > 9) n -= 9; } s += n; d = !d; } return s % 10 === 0; }
function tcValid(t) {                                      // TC kimlik no algoritması (yanlış pozitifi azaltır)
    if (!/^[1-9]\d{10}$/.test(t)) return false;
    const d = t.split('').map(Number);
    const a = (d[0] + d[2] + d[4] + d[6] + d[8]) * 7 - (d[1] + d[3] + d[5] + d[7]);
    if (((a % 10) + 10) % 10 !== d[9]) return false;
    return d.slice(0, 10).reduce((x, y) => x + y, 0) % 10 === d[10];
}
const SEV_NAME = { 1: 'hafif', 2: 'orta', 3: 'agir', 4: 'kritik' };
const CAT = {
    mild: 'Hafif küfür', insult: 'Ağır hakaret/taciz', threat: 'Tehdit', blackmail: 'Şantaj', drugs: 'Uyuşturucu satışı/teşviki',
    sexual: 'Cinsel taciz/uygunsuz içerik', child: 'Çocuk güvenliği şüphesi', pii: 'Kişisel bilgi paylaşımı', spam: 'Spam/dolandırıcılık',
    link: 'Zararlı bağlantı', report: 'Kullanıcı raporu', profile: 'Profil içeriği', flood: 'Mesaj seli/bot'
};

// metni analiz eder -> { hits:[{cat,sev,why}], ctx:{edu,quote,second} }
function analyze(text) {
    const raw = String(text || '');
    const t = norm(raw);
    const hits = [];
    const second = RX.second.test(t);
    const edu = RX.edu.test(t);
    const quote = RX.quote.test(raw);

    // küfür / hakaret
    const hard = RX.profanityHard.test(t) || RX.family.test(t);
    const mild = RX.profanityMild.test(t);
    if (RX.family.test(t) || (hard && second)) hits.push({ cat: 'insult', sev: 2, why: 'hedefli ağır hakaret' });
    else if (hard || mild) hits.push({ cat: 'mild', sev: 1, why: 'küfür' });

    // tehdit / şantaj
    const gameCtx = /(?:yaris|pist|viraj|drift|touge|\btur\b|\blap\b|rakip|oyun|harita|kart\b|araba|ha ha|haha|xd\b|:d\b)/.test(t) || /[😂🤣😆😜😝]/u.test(raw);
    if (RX.deathThreat.test(t)) hits.push({ cat: 'threat', sev: 4, why: 'ölüm/şiddet tehdidi kalıbı', eduSoft: gameCtx && /gebert|vur/.test(t) && !/ol?dur|bicak|katled/.test(t) });
    else if (RX.findThreat.test(t)) hits.push({ cat: 'threat', sev: 3, why: 'takip/yer bilme tehdidi kalıbı' });
    if (RX.blackmail.test(t)) hits.push({ cat: 'blackmail', sev: 4, why: 'şantaj kalıbı' });

    // uyuşturucu
    if (RX.drugWord.test(t) && RX.drugSale.test(t)) hits.push({ cat: 'drugs', sev: 3, why: 'madde + satış/temin ifadesi', eduSoft: RX.drugEdu.test(t) });

    // cinsel / çocuk
    const sex = RX.sexExplicit.test(t), sexT = RX.sexTarget.test(t), child = RX.child.test(t), groom = RX.grooming.test(t);
    if (child && (sex || sexT || groom) && (second || sexT || groom)) hits.push({ cat: 'child', sev: 4, why: 'çocuk bağlamı + cinsel/özel iletişim kalıbı', eduSoft: RX.abuseEdu.test(t) });
    else if ((sex && second) || sexT) hits.push({ cat: 'sexual', sev: 3, why: 'cinsel içerik + hedef', eduSoft: edu });

    // kişisel bilgi
    const digits = raw.replace(/[^\d]/g, ' ').split(/\s+/);
    let pii = '';
    if (RX.phone.test(raw)) pii = 'telefon';
    else if (RX.email.test(raw)) pii = 'e-posta';
    else if (RX.iban.test(raw)) pii = 'IBAN';
    else if (RX.addr.test(t)) pii = 'adres';
    else if (raw.replace(/[\s\-]/g, '').match(/\b\d{16}\b/g) && raw.replace(/[\s\-]/g, '').match(/\b\d{16}\b/g).some(luhn)) pii = 'kart no';
    else if (digits.some(tcValid)) pii = 'TC kimlik no';
    if (pii) hits.push({ cat: 'pii', sev: 2, why: pii });

    // spam / dolandırıcılık / bağlantı
    if (RX.spamFraud.test(t)) hits.push({ cat: 'spam', sev: 2, why: 'dolandırıcılık/spam kalıbı' });
    const urls = raw.match(RX.url) || [];
    if (urls.some(u => RX.badUrl.test(norm(u)) || RX.badUrl.test(u.toLowerCase()))) hits.push({ cat: 'link', sev: 3, why: 'şüpheli/kısaltılmış/zararlı bağlantı' });
    else if (urls.length > 3) hits.push({ cat: 'spam', sev: 2, why: 'çok fazla bağlantı' });
    return { hits, ctx: { edu, quote, second } };
}

// ---------------------------------------------------------------- modül
module.exports = function initModeration(deps) {
    const { io, mongoose, UserSession, Message, getAdmins, botPost, botWhisper, BOT } = deps;
    const OWNERS = String(process.env.OWNER_USERS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const SEC_LOG_DAYS = Math.max(7, parseInt(process.env.SEC_LOG_DAYS || '180', 10) || 180);   // IP/güvenlik kaydı saklama (gün) — avukat onayıyla ayarlayın
    const EVENT_DAYS = Math.max(30, parseInt(process.env.MOD_EVENT_DAYS || '365', 10) || 365);
    const lc = (s) => String(s || '').toLocaleLowerCase('tr');

    // ---------- modeller (YENİ koleksiyonlar; mevcut şemalara dokunulmaz) ----------
    const S = mongoose.Schema;
    const ModEvent = mongoose.models.ModEvent || mongoose.model('ModEvent', new S({
        ts: { type: Date, default: Date.now, expires: EVENT_DAYS * 86400 }, userId: String, username: String, room: String, source: { type: String, default: 'auto' },
        category: String, categoryName: String, severity: Number, why: String, text: String, context: Array,
        autoAction: String, urgent: { type: Boolean, default: false }, status: { type: String, default: 'pending' },
        reporter: String, history: Array, prevHash: String, hash: String
    }));
    const ModUser = mongoose.models.ModUser || mongoose.model('ModUser', new S({
        key: { type: String, unique: true }, username: String, chatBlockedUntil: { type: Number, default: 0 }, permBan: { type: Boolean, default: false },
        strikes: { type: [Number], default: [] }, note: { type: String, default: '' }
    }));
    const SecLog = mongoose.models.SecLog || mongoose.model('SecLog', new S({
        ts: { type: Date, default: Date.now, expires: SEC_LOG_DAYS * 86400 }, kind: String, username: String, ip: String, ipSrc: String, xff: String, ua: String, prevHash: String, hash: String
    }));
    const AccessAudit = mongoose.models.AccessAudit || mongoose.model('AccessAudit', new S({
        ts: { type: Date, default: Date.now }, admin: String, role: String, action: String, detail: String
    }));

    // ---------- bellek önbelleği ----------
    const userState = new Map();                       // key -> {chatBlockedUntil, permBan, strikes}
    const ukey = (n) => lc(n);
    async function loadUser(name) {
        const k = ukey(name);
        if (userState.has(k)) return userState.get(k);
        let d = null; try { d = await ModUser.findOne({ key: k }).lean(); } catch (e) { throw e; }
        const st = { chatBlockedUntil: d ? d.chatBlockedUntil : 0, permBan: d ? !!d.permBan : false, strikes: d ? (d.strikes || []) : [] };
        userState.set(k, st); return st;
    }
    async function saveUser(name) {
        const k = ukey(name), st = userState.get(k); if (!st) return;
        await ModUser.updateOne({ key: k }, { $set: { username: name, chatBlockedUntil: st.chatBlockedUntil, permBan: st.permBan, strikes: st.strikes.slice(-30) } }, { upsert: true });
    }
    (async () => { try { const rows = await ModUser.find({ $or: [{ chatBlockedUntil: { $gt: Date.now() } }, { permBan: true }] }).lean(); rows.forEach(d => userState.set(d.key, { chatBlockedUntil: d.chatBlockedUntil, permBan: !!d.permBan, strikes: d.strikes || [] })); } catch (e) { } })();

    // ---------- roller (RBAC) ----------
    // owner: OWNER_USERS ortam değişkeni (IP kayıtları, kalıcı ban, olay raporu). admin: mevcut yönetici listesi (inceleme/karar).
    const roleCache = new Map();
    async function roleOf(socket) {
        const u = socket && socket.username; if (!u) return 'none';
        const c = roleCache.get(u); if (c && Date.now() - c.t < 30000) return c.r;
        const r = await roleOf2(u); roleCache.set(u, { r, t: Date.now() }); return r;
    }
    async function roleOf2(u) {
        let ok = false;
        try { const d = await UserSession.findOne({ username: u }, { passHash: 1 }).lean(); ok = !!(d && d.passHash); } catch (e) { return 'none'; }
        if (!ok) return 'none';                                    // şifresiz hesap yönetici işlemi yapamaz (taklit riski)
        if (OWNERS.includes(lc(u))) return 'owner';
        if ((getAdmins() || []).includes(u)) return 'admin';
        return 'none';
    }
    async function audit(socket, role, action, detail) { try { await AccessAudit.create({ admin: socket.username, role, action, detail: String(detail || '').slice(0, 300) }); } catch (e) { console.error('audit:', e.message); } }

    // ---------- IP (sadece güvenlik kaydı; sohbet/profilde ASLA yok) ----------
    function clientIp(socket) {
        const h = (socket.handshake && socket.handshake.headers) || {};
        const pick = (v) => String(v || '').split(',')[0].trim();
        const cf = pick(h['cf-connecting-ip']), tc = pick(h['true-client-ip']), xf = pick(h['x-forwarded-for']);
        const addr = (socket.handshake && socket.handshake.address) || '';
        if (cf) return { ip: cf, src: 'cf-connecting-ip', xff: String(h['x-forwarded-for'] || '').slice(0, 200) };
        if (tc) return { ip: tc, src: 'true-client-ip', xff: String(h['x-forwarded-for'] || '').slice(0, 200) };
        if (xf) return { ip: xf, src: 'x-forwarded-for(ilk; sahtelenebilir)', xff: String(h['x-forwarded-for'] || '').slice(0, 200) };
        return { ip: addr, src: 'socket', xff: '' };
    }
    let lastSecHash = '';
    (async () => { try { const l = await SecLog.findOne().sort({ ts: -1 }).lean(); if (l) lastSecHash = l.hash || ''; } catch (e) { } })();
    async function secLog(kind, socket, username) {
        try {
            const c = clientIp(socket), ua = String(((socket.handshake || {}).headers || {})['user-agent'] || '').slice(0, 120);
            const rec = { ts: new Date(), kind, username: username || socket.username || '', ip: c.ip, ipSrc: c.src, xff: c.xff, ua, prevHash: lastSecHash };
            rec.hash = sha(lastSecHash + '|' + [rec.ts.toISOString(), kind, rec.username, rec.ip, rec.ipSrc, ua].join('|'));
            lastSecHash = rec.hash;
            await SecLog.create(rec);
        } catch (e) { console.error('secLog:', e.message); }
    }
    let lastEvHash = '';
    (async () => { try { const l = await ModEvent.findOne().sort({ ts: -1 }).lean(); if (l) lastEvHash = l.hash || ''; } catch (e) { } })();

    // ---------- olay oluşturma ----------
    async function roomContext(room, n) {
        try {
            const rows = await Message.find({ roomId: room }).sort({ _id: -1 }).limit(n || 5).lean();
            return rows.reverse().map(m => ({ user: m.user, text: String(m.text || '').slice(0, 300), ts: m.timestamp || null }));
        } catch (e) { return []; }
    }
    async function makeEvent(o) {
        const ts = new Date();
        const ev = {
            ts, userId: o.userId || '', username: o.username, room: o.room || '', source: o.source || 'auto', category: o.category, categoryName: CAT[o.category] || o.category,
            severity: o.severity || 1, why: o.why || '', text: String(o.text || '').slice(0, 1000), context: o.context || [], autoAction: o.autoAction || '', urgent: !!o.urgent,
            status: o.status || 'pending', reporter: o.reporter || '', history: [{ ts, by: 'sistem', action: o.autoAction || 'kayıt', note: 'otomatik kayıt' }], prevHash: lastEvHash
        };
        ev.hash = sha(lastEvHash + '|' + [ts.toISOString(), ev.username, ev.category, ev.severity, ev.text, ev.autoAction].join('|'));
        lastEvHash = ev.hash;
        const doc = await ModEvent.create(ev);
        if (ev.urgent) notifyAdmins({ id: String(doc._id), cat: ev.categoryName, user: ev.username, urgent: true });
        return doc;
    }
    function notifyAdmins(p) {
        const adm = new Set(getAdmins() || []);
        for (const [, s] of io.sockets.sockets) {
            if (s.username && (adm.has(s.username) || OWNERS.includes(lc(s.username)))) s.emit('mod_alert', p);
        }
    }

    // ---------- karar ----------
    const MIN = 60000;
    function strikeCount(st, windowMs) { const now = Date.now(); st.strikes = st.strikes.filter(t => now - t < 7 * 86400000); return st.strikes.filter(t => now - t < windowMs).length; }
    function say(socket, text) { try { botWhisper(socket, BOT.mod, text); } catch (e) { } }

    // flood: aynı mesajın tekrarı / çok hızlı
    const recent = new Map();                       // key -> [{t, h}]
    function floodCheck(name, text) {
        const k = ukey(name), now = Date.now(); let a = recent.get(k) || [];
        a = a.filter(x => now - x.t < 30000);
        const h = sha(norm(text)).slice(0, 16);
        a.push({ t: now, h }); recent.set(k, a);
        const same = a.filter(x => x.h === h).length;
        const caps = text.length > 12 && (text.replace(/[^A-ZÇĞİÖŞÜ]/g, '').length / text.replace(/[^A-Za-zÇĞİÖŞÜçğıöşü]/g, '').length || 0) > .8;
        return same >= 3 || a.length >= 12 || (caps && same >= 2);
    }

    // true => yayınla. false => yayınlama (kullanıcıya gerekli bildirim yapılır)
    async function check(socket, who, text, room) {
        try {
            if (!who) return false;
            const role = await roleOf(socket);
            if (role !== 'none') return true;                                   // yöneticiler denetim dışı (kayıt tutulmaz)
            const st = await loadUser(who);
            if (st.permBan) { say(socket, 'Hesabın sohbet için kalıcı olarak kapatılmış. İtiraz için yönetici ile iletişime geç.'); return false; }
            if (st.chatBlockedUntil > Date.now()) {
                const m = Math.ceil((st.chatBlockedUntil - Date.now()) / MIN);
                say(socket, 'Sohbet kısıtlamasın var (yaklaşık ' + (m > 90 ? Math.ceil(m / 60) + ' saat' : m + ' dk') + '). Karar bir yönetici tarafından gözden geçirilebilir.'); return false;
            }
            text = String(text || '');
            if (!text) return true;
            if (text.length > 2000) { say(socket, 'Mesaj çok uzun.'); return false; }
            if (floodCheck(who, text)) {
                st.strikes.push(Date.now()); const n = strikeCount(st, 10 * MIN);
                st.chatBlockedUntil = Date.now() + Math.min(60, 2 * n) * MIN; await saveUser(who);
                say(socket, 'Çok hızlı/tekrarlı mesaj. Kısa süre sohbet kısıtlandı.');
                await makeEvent({ username: who, room, category: 'flood', severity: 1, why: 'tekrar/hız', text, autoAction: 'kısa süreli kısıt', status: 'auto' });
                return false;
            }
            const { hits, ctx } = analyze(text);
            if (!hits.length) return true;
            hits.sort((a, b) => b.sev - a.sev);
            const top = hits[0];
            const soft = top.eduSoft || (ctx.edu && !ctx.second) || (ctx.quote && !ctx.second);   // eğitim/haber/alıntı bağlamı: otomatik suçlama yok
            const context = await roomContext(room, 5);
            const userId = '';

            if (top.cat === 'mild') return true;                                // eski küfür filtresi (uyarı/susturma) devam eder
            if (soft && top.cat !== 'pii' && top.cat !== 'link' && top.cat !== 'spam') {
                // belirsiz/eğitim bağlamı: YAYINLA, ama insan incelemesine kuyruğa al (yaptırım yok)
                await makeEvent({ userId, username: who, room, category: top.cat, severity: top.sev, why: top.why + ' (eğitim/haber/alıntı bağlamı olabilir)', text, context, autoAction: 'yayınlandı - inceleme', status: 'pending', urgent: top.sev >= 4 && top.cat !== 'threat' });
                return true;
            }
            if (top.cat === 'pii') { say(socket, 'Güvenliğin için ' + top.why + ' paylaşımı engellendi. Kişisel bilgilerini sohbette paylaşma.'); await makeEvent({ username: who, room, category: 'pii', severity: 1, why: top.why, text: '[kişisel bilgi - içerik saklanmadı]', autoAction: 'engellendi', status: 'auto' }); return false; }
            if (top.cat === 'spam' || top.cat === 'link') {
                st.strikes.push(Date.now()); const n = strikeCount(st, 60 * MIN);
                if (n >= 3) st.chatBlockedUntil = Date.now() + 30 * MIN;
                await saveUser(who);
                say(socket, top.cat === 'link' ? 'Şüpheli bağlantı engellendi.' : 'Spam/dolandırıcılık şüphesi nedeniyle mesaj engellendi.' + (n >= 3 ? ' Kısa süre kısıtlandın.' : ''));
                await makeEvent({ username: who, room, category: top.cat, severity: top.sev, why: top.why, text, context, autoAction: 'engellendi' + (n >= 3 ? ' + 30dk kısıt' : ''), status: n >= 3 ? 'pending' : 'auto' });
                return false;
            }
            if (top.cat === 'insult') {
                st.strikes.push(Date.now());
                const n24 = strikeCount(st, 86400000);
                let mins = 0, act = 'engellendi + uyarı', status = 'auto';
                if (n24 === 2) mins = 10; else if (n24 === 3) mins = 60; else if (n24 >= 4) { mins = 360; status = 'pending'; }
                if (mins) { st.chatBlockedUntil = Date.now() + mins * MIN; act = 'engellendi + ' + mins + ' dk kısıt'; }
                await saveUser(who);
                say(socket, 'Hakaret/taciz içeren mesaj yayınlanmadı. ' + (mins ? 'Tekrar nedeniyle ' + mins + ' dk sohbet kısıtlandı.' : 'Bu bir uyarıdır.'));
                await makeEvent({ username: who, room, category: 'insult', severity: 2, why: top.why, text, context, autoAction: act, status });
                return false;
            }
            if (top.sev === 3) {                                                  // tehdit / uyuşturucu / cinsel taciz: gizle + 30 dk kısıt + inceleme
                st.chatBlockedUntil = Date.now() + 30 * MIN; st.strikes.push(Date.now()); await saveUser(who);
                say(socket, 'Mesajın yayınlanmadı ve yönetici incelemesine gönderildi. Geçici sohbet kısıtlaması uygulandı.');
                await makeEvent({ userId, username: who, room, category: top.cat, severity: 3, why: top.why, text, context, autoAction: 'gizlendi + 30 dk kısıt', status: 'pending' });
                return false;
            }
            // sev 4: kritik — hemen gizle, hesabı inceleme süresince kısıtla (24 saat; yönetici kaldırabilir/uzatabilir), acil kuyruk
            st.chatBlockedUntil = Date.now() + 24 * 60 * MIN; st.strikes.push(Date.now()); await saveUser(who);
            say(socket, 'Mesajın yayınlanmadı. Hesabın inceleme süresince sohbette kısıtlandı; bir yönetici durumu değerlendirecek.');
            await makeEvent({ userId, username: who, room, category: top.cat, severity: 4, why: top.why, text, context, autoAction: 'gizlendi + 24 saat kısıt (inceleme bekliyor)', status: 'pending', urgent: true });
            await secLog('critical_event', socket, who);
            return false;
        } catch (e) {
            console.error('moderasyon hatası (mesaj engellendi):', e.message);
            say(socket, 'Moderasyon sistemi şu an çalışmıyor; güvenlik için mesaj gönderilemedi. Biraz sonra tekrar dene.');
            return false;                                                         // FAIL-CLOSED
        }
    }

    // ---------- profil denetimi (kullanıcı adı, grup adı, avatar URL) ----------
    // Sınır: avatar GÖRSELİNİN içeriği yerel olarak tanınamaz. Sadece URL/metin desenleri + kullanıcı raporu + yönetici incelemesi.
    async function profileCheck(socket, field, value, opts) {
        try {
            value = String(value || '');
            if (!value) return { ok: true };
            const t = norm(value);
            if (field === 'avatar') {
                const bad = RX.badUrl.test(value.toLowerCase()) || (/^data:/i.test(value) && !/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(value)) || /^javascript:/i.test(value);
                if (bad) { await makeEvent({ username: socket.username || '', category: 'profile', severity: 2, why: 'avatar: şüpheli bağlantı/biçim', text: value.slice(0, 200), autoAction: 'reddedildi', status: 'auto', source: 'profile' }); return { ok: false, message: 'Bu profil resmi bağlantısı kabul edilmedi.' }; }
                return { ok: true };
            }
            const a = analyze(value);
            const bad = a.hits.find(h => ['insult', 'mild', 'sexual', 'child', 'threat', 'drugs', 'link', 'pii', 'spam'].includes(h.cat) && !(h.cat === 'mild' && false));
            const imp = /(?:admin|yonetici|moderator|moderatör|destek|support|official|resmi|resmî|owner|kurucu)/.test(t) && !OWNERS.includes(lc(value)) && !(getAdmins() || []).includes(value);
            if (bad) {
                await makeEvent({ username: opts && opts.target || socket.username || '', category: 'profile', severity: bad.sev, why: field + ': ' + bad.why, text: value.slice(0, 200), autoAction: 'reddedildi', status: bad.sev >= 3 ? 'pending' : 'auto', source: 'profile' });
                return { ok: false, message: 'Bu ad/yazı uygun değil, başka bir şey dene.' };
            }
            if (imp) {
                await makeEvent({ username: socket.username || value, category: 'profile', severity: 2, why: field + ': yönetici/resmî görünümlü ad (taklit riski)', text: value.slice(0, 200), autoAction: 'reddedildi', status: 'auto', source: 'profile' });
                return { ok: false, message: 'Bu ad yönetici/resmî hesap gibi göründüğü için kullanılamaz.' };
            }
            return { ok: true };
        } catch (e) { console.error('profileCheck:', e.message); return { ok: false, message: 'Şu an doğrulanamadı, biraz sonra tekrar dene.' }; }   // fail-closed
    }

    // ---------- soket olayları ----------
    const reportRate = new Map();
    function attach(socket) {
        secLog('connect', socket).catch(() => { });
        const reply = (cb, o) => { if (typeof cb === 'function') cb(o); };
        const need = async (cb, roles) => { const r = await roleOf(socket); if (!roles.includes(r)) { reply(cb, { ok: false, error: 'yetkisiz' }); return null; } return r; };

        socket.on('mod_whoami', async (cb) => { reply(cb, { ok: true, role: await roleOf(socket) }); });

        // kullanıcı raporu
        socket.on('report_message', async (d, cb) => {
            try {
                if (!socket.username) return reply(cb, { ok: false, message: 'Önce giriş yap.' });
                const now = Date.now(), k = ukey(socket.username), a = (reportRate.get(k) || []).filter(t => now - t < 3600000);
                if (a.length >= 10) return reply(cb, { ok: false, message: 'Çok fazla rapor gönderdin, biraz sonra dene.' });
                d = d || {};
                const reason = ['hakaret', 'tehdit', 'cinsel', 'cocuk', 'uyusturucu', 'spam', 'kisisel', 'diger'].includes(d.reason) ? d.reason : 'diger';
                let msg = null; try { if (d.msgId && /^[a-f0-9]{24}$/i.test(String(d.msgId))) msg = await Message.findById(d.msgId).lean(); } catch (e) { }
                if (!msg) return reply(cb, { ok: false, message: 'Mesaj bulunamadı.' });
                if (!deps.canAccessRoom(socket, msg.roomId)) return reply(cb, { ok: false, message: 'Bu mesaja erişimin yok.' });
                if (lc(msg.user) === lc(socket.username)) return reply(cb, { ok: false, message: 'Kendi mesajını raporlayamazsın.' });
                const dup = await ModEvent.findOne({ source: 'report', reporter: socket.username, text: String(msg.text || '').slice(0, 1000), username: msg.user }).lean();
                if (dup) return reply(cb, { ok: true, message: 'Bu mesajı zaten raporladın.' });
                a.push(now); reportRate.set(k, a);
                const sev = { cocuk: 4, tehdit: 3, cinsel: 3, uyusturucu: 3 }[reason] || 2;
                const catMap = { hakaret: 'insult', tehdit: 'threat', cinsel: 'sexual', cocuk: 'child', uyusturucu: 'drugs', spam: 'spam', kisisel: 'pii', diger: 'report' };
                await makeEvent({ username: msg.user, room: msg.roomId, source: 'report', category: catMap[reason], severity: sev, why: 'kullanıcı raporu: ' + reason, text: msg.text, context: await roomContext(msg.roomId, 5), autoAction: 'yayında kaldı - inceleme bekliyor', status: 'pending', urgent: reason === 'cocuk', reporter: socket.username });
                reply(cb, { ok: true, message: 'Raporun alındı. Yöneticiler inceleyecek. Teşekkürler.' });
            } catch (e) { console.error('report:', e.message); reply(cb, { ok: false, message: 'Rapor kaydedilemedi.' }); }
        });

        // yönetici: liste
        socket.on('mod_list', async (f, cb) => {
            try {
                const role = await need(cb, ['admin', 'owner']); if (!role) return;
                f = f || {}; const q = {};
                if (['pending', 'upheld', 'dismissed', 'auto', 'escalated'].includes(f.status)) q.status = f.status;
                if (f.urgent) q.urgent = true;
                if (f.user) q.username = String(f.user).slice(0, 40);
                const rows = await ModEvent.find(q, { hash: 0, prevHash: 0 }).sort({ urgent: -1, ts: -1 }).limit(Math.min(200, +f.limit || 100)).lean();
                await audit(socket, role, 'mod_list', JSON.stringify(q));
                reply(cb, { ok: true, role, rows: rows.map(r => ({ id: String(r._id), ts: r.ts, user: r.username, room: r.room, source: r.source, cat: r.categoryName, sev: r.severity, why: r.why, text: r.text, context: r.context, action: r.autoAction, urgent: r.urgent, status: r.status, reporter: r.reporter, history: r.history })) });
            } catch (e) { console.error('mod_list', e.message); reply(cb, { ok: false, error: 'sunucu hatası' }); }
        });

        // yönetici: karar (yanlış kararı düzeltme dahil)
        socket.on('mod_decide', async (d, cb) => {
            try {
                const role = await need(cb, ['admin', 'owner']); if (!role) return;
                d = d || {}; if (!/^[a-f0-9]{24}$/i.test(String(d.id))) return reply(cb, { ok: false, error: 'geçersiz id' });
                const ev = await ModEvent.findById(d.id); if (!ev) return reply(cb, { ok: false, error: 'bulunamadı' });
                const note = String(d.note || '').slice(0, 300);
                const A = String(d.action);
                const st = await loadUser(ev.username);
                if (A === 'dismiss') { ev.status = 'dismissed'; st.chatBlockedUntil = 0; st.strikes = st.strikes.slice(0, Math.max(0, st.strikes.length - 1)); }
                else if (A === 'uphold') { ev.status = 'upheld'; }
                else if (A === 'restrict') { const m = Math.min(43200, Math.max(1, +d.minutes || 60)); st.chatBlockedUntil = Date.now() + m * MIN; ev.status = 'upheld'; }
                else if (A === 'unrestrict') { st.chatBlockedUntil = 0; ev.status = ev.status === 'pending' ? 'dismissed' : ev.status; }
                else if (A === 'escalate') { ev.status = 'escalated'; ev.urgent = true; }
                else if (A === 'ban' || A === 'unban') {
                    if (role !== 'owner') return reply(cb, { ok: false, error: 'kalıcı ban/af sadece sahip (OWNER_USERS) yetkisi' });
                    if (!note) return reply(cb, { ok: false, error: 'kalıcı ban için gerekçe şart' });
                    st.permBan = A === 'ban'; ev.status = A === 'ban' ? 'upheld' : 'dismissed';
                    if (A === 'ban') for (const [, s] of io.sockets.sockets) if (s.username && lc(s.username) === lc(ev.username)) s.emit('banned_notice', { message: 'Hesabın sohbet için kapatıldı.' });
                } else return reply(cb, { ok: false, error: 'bilinmeyen işlem' });
                await saveUser(ev.username);
                ev.history.push({ ts: new Date(), by: socket.username, role, action: A, note });
                ev.markModified('history'); await ev.save();
                await audit(socket, role, 'mod_decide', A + ' ' + d.id);
                reply(cb, { ok: true, status: ev.status });
            } catch (e) { console.error('mod_decide', e.message); reply(cb, { ok: false, error: 'sunucu hatası' }); }
        });

        // sahip: IP/güvenlik kayıtları (erişim denetlenir)
        socket.on('mod_seclog', async (f, cb) => {
            try {
                const role = await need(cb, ['owner']); if (!role) return;
                f = f || {}; const q = {}; if (f.user) q.username = String(f.user).slice(0, 40);
                const rows = await SecLog.find(q).sort({ ts: -1 }).limit(Math.min(300, +f.limit || 100)).lean();
                await audit(socket, role, 'seclog_read', JSON.stringify(q) + ' n=' + rows.length);
                reply(cb, { ok: true, days: SEC_LOG_DAYS, note: 'IP bilgisi proxy başlıklarından gelir; X-Forwarded-For istemci tarafından sahtelenebilir. Bir kişinin kimliğini kanıtlamaz.', rows: rows.map(r => ({ ts: r.ts, kind: r.kind, user: r.username, ip: r.ip, src: r.ipSrc, ua: r.ua })) });
            } catch (e) { reply(cb, { ok: false, error: 'sunucu hatası' }); }
        });
        socket.on('mod_audit', async (f, cb) => {
            try { const role = await need(cb, ['owner']); if (!role) return; const rows = await AccessAudit.find().sort({ ts: -1 }).limit(200).lean(); reply(cb, { ok: true, rows }); } catch (e) { reply(cb, { ok: false }); }
        });
        // bütünlük: zincir doğrulama
        socket.on('mod_verify', async (f, cb) => {
            try {
                const role = await need(cb, ['owner', 'admin']); if (!role) return;
                const rows = await ModEvent.find().sort({ ts: 1 }).limit(5000).lean(); let bad = 0, prev = null;
                let tampered = 0; for (const r of rows) { const h = sha((r.prevHash || '') + '|' + [new Date(r.ts).toISOString(), r.username, r.category, r.severity, r.text, r.history && r.history[0] ? r.history[0].action : r.autoAction].join('|')); if (h !== r.hash) tampered++; if (prev !== null && r.prevHash !== prev) bad++; prev = r.hash; }
                await audit(socket, role, 'verify', 'n=' + rows.length);
                reply(cb, { ok: true, checked: rows.length, brokenLinks: bad, tamperedRecords: tampered, note: 'Zincir kopukluğu = kayıt silinmiş/eklenmiş olabilir (süre dolumu silmeleri de kopukluk yaratır).' });
            } catch (e) { reply(cb, { ok: false }); }
        });
        // ciddi olay raporu (yetkili yetişkine sunulmak üzere). Otomatik ihbar YOK.
        socket.on('mod_incident', async (id, cb) => {
            try {
                const role = await need(cb, ['owner', 'admin']); if (!role) return;
                if (!/^[a-f0-9]{24}$/i.test(String(id))) return reply(cb, { ok: false });
                const ev = await ModEvent.findById(id).lean(); if (!ev) return reply(cb, { ok: false });
                await audit(socket, role, 'incident_export', String(id));
                const rep = {
                    belge: 'Project-TR olay raporu (otomatik hazırlanmıştır, DOĞRULANMAMIŞTIR)',
                    uyari: 'Bu rapor bir suç tespiti değildir. Otomatik sistem yalnızca şüpheli içeriği ayırmıştır. Başvuru kararı sorumlu yetişkin ve hukuk danışmanına aittir. Yasa dışı görseller kopyalanmaz/saklanmaz; bu rapor yalnızca metin içerir.',
                    olusturma: new Date().toISOString(), olusturan: socket.username,
                    olay: { id: String(ev._id), zaman: ev.ts, kullanici: ev.username, oda: ev.room, kaynak: ev.source, kategori: ev.categoryName, siddet: ev.severity, gerekce: ev.why, mesaj: ev.text, baglam: ev.context, otomatikIslem: ev.autoAction, durum: ev.status, raporlayan: ev.reporter, gecmis: ev.history },
                    butunluk: { hash: ev.hash, oncekiHash: ev.prevHash, algoritma: 'SHA-256 zincir' }
                };
                if (role === 'owner') { const sl = await SecLog.find({ username: ev.username }).sort({ ts: -1 }).limit(20).lean(); rep.guvenlikKayitlari = sl.map(r => ({ zaman: r.ts, tur: r.kind, ip: r.ip, kaynak: r.ipSrc })); await audit(socket, role, 'seclog_in_incident', ev.username); }
                reply(cb, { ok: true, report: rep });
            } catch (e) { reply(cb, { ok: false }); }
        });
    }

    async function isBanned(name) { try { return (await loadUser(name)).permBan; } catch (e) { return false; } }
    // hızlı denetim (kısa oyun içi metinler: d3_say vb.) — senkron değil, true => izin
    async function checkQuick(socket, text) { return check(socket, socket.username, text, 'global'); }

    return { check, checkQuick, attach, profileCheck, isBanned, analyze, norm, secLog, roleOf };
};
module.exports.analyze = analyze; module.exports.norm = norm;
