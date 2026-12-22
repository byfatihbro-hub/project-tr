'use strict';
// Project TR — Yapay zekâ sağlayıcı katmanı: Gemini (birincil) -> Groq (yedek).
// * SADECE açık komutlarla (/bot, /sor, /araştır) çağrılır. Normal oyuncu mesajı buradan GEÇMEZ.
// * API anahtarları yalnızca sunucu ortam değişkenlerinden okunur; loglanmaz, istemciye gönderilmez.
// * Sınırlar sunucuda: kullanıcı başı günlük, genel günlük, aynı anda en fazla N istek, zaman aşımı, kapatma anahtarı.
const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : d; };

module.exports = function initAI(deps) {
    const trDay = deps.trDay;
    const cfg = () => ({
        enabled: String(process.env.AI_ENABLED || 'true').toLowerCase() !== 'false' && process.env.AI_ENABLED !== '0',
        gKey: process.env.GEMINI_API_KEY || '', gModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        qKey: process.env.GROQ_API_KEY || '', qModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        timeout: Math.min(60000, Math.max(3000, num(process.env.AI_PROVIDER_TIMEOUT, 15000))),   // ms
        userDaily: num(process.env.AI_DAILY_USER_LIMIT, 20), globalDaily: num(process.env.AI_GLOBAL_DAILY_LIMIT, 400),
        maxConcurrent: Math.max(1, num(process.env.AI_MAX_CONCURRENT, 4)), userCooldownMs: num(process.env.AI_USER_COOLDOWN_MS, 6000)
    });
    const st = { day: '', global: 0, users: {}, last: {}, inflight: 0, stats: { gemini: { ok: 0, fail: 0 }, groq: { ok: 0, fail: 0 }, blocked: 0, bothFailed: 0, estTokens: 0 } };
    function roll() { const d = trDay(); if (st.day !== d) { st.day = d; st.global = 0; st.users = {}; } }
    function configured() { const c = cfg(); return c.enabled && !!(c.gKey || c.qKey); }

    // kota ayırma — sunucu tarafında. Dönen string doluysa istek REDDEDİLDİ.
    function reserve(user) {
        const c = cfg(); roll();
        if (!c.enabled) return 'Yapay zekâ şu an yönetici tarafından kapatıldı.';
        if (!c.gKey && !c.qKey) return 'Yapay zekâ henüz yapılandırılmadı.';
        const now = Date.now();
        if (now - (st.last[user] || 0) < c.userCooldownMs) return 'Biraz yavaş, birkaç saniye sonra tekrar dene.';
        if (st.global >= c.globalDaily) { st.stats.blocked++; return 'Bugünlük yapay zekâ kotası doldu. Yarın (gece 00:00 TR saati) tekrar dene.'; }
        if ((st.users[user] || 0) >= c.userDaily) { st.stats.blocked++; return 'Bugünlük yapay zekâ hakkın doldu (günde ' + c.userDaily + '). Yarın (00:00 TR) yenilenir.'; }
        if (st.inflight >= c.maxConcurrent) return 'Şu an yapay zekâ çok meşgul, birkaç saniye sonra tekrar dene.';
        st.last[user] = now; st.global++; st.users[user] = (st.users[user] || 0) + 1; return '';
    }
    function refund(user) { st.global = Math.max(0, st.global - 1); st.users[user] = Math.max(0, (st.users[user] || 1) - 1); }

    async function callGemini(c, system, messages, maxTokens) {
        const body = {
            systemInstruction: { parts: [{ text: system }] },
            contents: messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content) }] })),
            generationConfig: { maxOutputTokens: maxTokens || 350, temperature: 0.7 }
        };
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(c.gModel) + ':generateContent', {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': c.gKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(c.timeout)
        });
        if (!r.ok) { const e = new Error('gemini ' + r.status); e.status = r.status; throw e; }
        const j = await r.json();
        const cand = j.candidates && j.candidates[0];
        const txt = cand && cand.content && cand.content.parts ? cand.content.parts.map(p => p.text || '').join('').trim() : '';
        if (!txt) { const e = new Error('gemini bos-yanit'); e.status = 0; throw e; }       // güvenlik filtresi/boş cevap -> yedeğe geç
        return txt;
    }
    async function callGroq(c, system, messages, maxTokens) {
        const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.qKey },
            body: JSON.stringify({ model: c.qModel, max_tokens: maxTokens || 350, temperature: 0.7, messages: [{ role: 'system', content: system }].concat(messages.map(m => ({ role: m.role, content: String(m.content) }))) }),
            signal: AbortSignal.timeout(c.timeout)
        });
        if (!r.ok) { const e = new Error('groq ' + r.status); e.status = r.status; throw e; }
        const j = await r.json();
        const txt = j.choices && j.choices[0] && j.choices[0].message ? String(j.choices[0].message.content || '').trim() : '';
        if (!txt) { const e = new Error('groq bos-yanit'); e.status = 0; throw e; }
        return txt;
    }
    // Gemini -> (geçici hata/zaman aşımı/kota) -> Groq. 400/401/403 gibi kalıcı yapılandırma hatalarında da yedeğe geçilir (kullanıcı fark etmez), ama sayaçta görünür.
    async function ask(user, system, messages, maxTokens) {
        const why = reserve(user); if (why) return { ok: false, limited: true, message: why };
        const c = cfg(); st.inflight++;
        try {
            const inChars = system.length + messages.reduce((a, m) => a + String(m.content).length, 0);
            if (c.gKey) {
                try { const t = await callGemini(c, system, messages, maxTokens); st.stats.gemini.ok++; st.stats.estTokens += Math.ceil((inChars + t.length) / 3.5); return { ok: true, text: t, provider: 'gemini' }; }
                catch (e) { st.stats.gemini.fail++; console.error('AI gemini hata:', e.status || e.name); }
            }
            if (c.qKey) {
                try { const t = await callGroq(c, system, messages, maxTokens); st.stats.groq.ok++; st.stats.estTokens += Math.ceil((inChars + t.length) / 3.5); return { ok: true, text: t, provider: 'groq' }; }
                catch (e) { st.stats.groq.fail++; console.error('AI groq hata:', e.status || e.name); }
            }
            st.stats.bothFailed++; refund(user);
            return { ok: false, message: 'Yapay zekâ şu an cevap veremiyor, biraz sonra tekrar dene. (Normal sohbet etkilenmez.)' };
        } finally { st.inflight--; }
    }
    // yönetici raporu (anahtar/mesaj içermez)
    function report() { roll(); const c = cfg(); return { day: st.day, enabled: c.enabled, gemini: !!c.gKey, groq: !!c.qKey, models: { gemini: c.gModel, groq: c.qModel }, usedToday: st.global, globalLimit: c.globalDaily, userLimit: c.userDaily, stats: st.stats, note: 'estTokens yaklaşık bir tahmindir; ücret hesabı için sağlayıcı panelindeki kullanımı esas alın.' }; }
    return { ask, configured, report, reserve };
};
