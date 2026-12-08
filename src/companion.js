/** Owner-only proactive chat. No model work happens on ordinary timer ticks. */
import { buildSystemPrompt } from './persona.js';
import { buildChatStyle } from './chat-style.js';
import { looksLikeRefusal } from './uncensor.js';

const KEY = 'companion';
const DAY_MS = 86_400_000;
const MINUTE = 60_000;

export function localClock(at, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(at));
    const get = (name) => parts.find((p) => p.type === name)?.value;
    return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

export function isQuietHour(hour, start, end) {
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function chatPreference(text) {
    const s = String(text ?? '').trim().replace(/[。！!～~\s]+$/g, '');
    if (/^(?:关闭|暂停|停止)主动聊天$/.test(s)) return 'off';
    if (/^(?:你)?(?:先)?(?:别|不要|不用)(?:再)?主动(?:来)?(?:找我(?:聊天)?|给我发消息)(?:了)?$/.test(s)) return 'off';
    if (/^(?:你)?(?:可以|恢复|开启)(?:主动聊天|主动找我(?:聊天)?|主动给我发消息)(?:了)?$/.test(s)) return 'on';
    if (/^(?:我)?(?:先去忙了|先忙了|去忙了|要开会了|晚点聊)$/.test(s)) return 'busy';
    if (/^(?:我)?(?:要睡了|去睡了|睡觉了|晚安)$/.test(s)) return 'sleep';
    return null;
}

export function createCompanion({ config, state, auth, bot, llm, memory, sessions, runtime, logger,
    now = () => Date.now(), random = Math.random }) {
    const cfg = config.companion;
    const timeZone = config.timezone || 'Asia/Shanghai';
    let online = false, stopped = false, timer = null, running = null, controller = null;
    let revision = 0;
    const read = () => {
        const saved = state.get(KEY, {});
        const data = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
        const day = localClock(now(), timeZone).day;
        const view = data.day === day ? { ...data } : { ...data, day, attempts: 0, sent: 0 };
        // 发送结果未知（pending）又一直等不到回复：24 小时后放开，别让机器人永久闭嘴。
        if (view.awaitingReply && view.lastPushAt && now() - view.lastPushAt > DAY_MS) {
            view.awaitingReply = false;
            if (view.pushStatus === 'pending') view.pushStatus = 'stale';
        }
        return view;
    };
    const save = (data, flush = false) => { state.set(KEY, data); if (flush) state.flush?.(); };
    const delay = () => cfg.idleMinMs + Math.floor(Math.max(0, Math.min(1, random())) * (cfg.idleMaxMs - cfg.idleMinMs));
    const quiet = () => isQuietHour(localClock(now(), timeZone).hour, cfg.quietStart, cfg.quietEnd);
    const enabled = (data) => cfg.enabled && data.enabled !== false;
    function cancel() {
        revision += 1;
        controller?.abort(Object.assign(new Error('新消息或关闭操作中止主动聊天'), { interrupt: true }));
    }

    function observe(msg) {
        if (msg?.kind !== 'c2c' || !auth.isOwner(msg.senderId)) return;
        cancel();
        const old = read();
        const data = old.ownerId === msg.senderId ? old : { day: old.day, attempts: old.attempts, sent: old.sent };
        const at = now();
        const preference = chatPreference(msg.content);
        let snoozeUntil = 0;
        if (preference === 'busy') snoozeUntil = at + 2 * 60 * MINUTE;
        if (preference === 'sleep') {
            // Find the next local quiet-window end, including when bedtime is unusually early.
            snoozeUntil = at + 30 * MINUTE;
            while (snoozeUntil < at + 30 * 60 * MINUTE && localClock(snoozeUntil, timeZone).hour !== cfg.quietEnd) snoozeUntil += 30 * MINUTE;
        }
        save({ ...data, ownerId: msg.senderId, previousUserAt: data.lastUserAt || 0,
            lastUserAt: at, awaitingReply: false, nextAt: at + delay(), snoozeUntil }, true);
    }

    function handleControl(text, ownerId) {
        if (!auth.isOwner(ownerId)) return null;
        const preference = chatPreference(text);
        if (!['on', 'off'].includes(preference)) return null;
        cancel();
        save({ ...read(), enabled: preference === 'on', nextAt: now() + delay(),
            ...(preference === 'on' ? { blockedUntil: 0 } : {}) }, true);
        return preference === 'off'
            ? '好，先不主动找你了。你想聊的时候发我就行。'
            : cfg.enabled ? '好呀，有合适的话题就来找你。你忙或者睡觉的时候，我会等着。' : '主动聊天的服务器总开关还关着，需要先打开 PROACTIVE_ENABLED。';
    }

    function onReply(ownerId) {
        if (!auth.isOwner(ownerId)) return;
        const data = read();
        if (data.ownerId !== ownerId) return;
        save({ ...data, lastReplyAt: now(), nextAt: Math.max(data.nextAt || 0, now() + delay()) });
    }

    function eligible(data) {
        return online && !stopped && enabled(data) && data.ownerId && auth.isOwner(data.ownerId)
            && data.lastUserAt > 0 && !data.awaitingReply && !quiet()
            && now() >= (data.nextAt || Infinity) && now() >= (data.snoozeUntil || 0)
            && now() >= (data.blockedUntil || 0) && now() - data.lastUserAt >= cfg.idleMinMs
            // 生成尝试给到 3 倍：模型说「没话题」不该把一天的机会全耗光
            && (data.attempts || 0) < cfg.dailyMax * 3 && (data.sent || 0) < cfg.dailyMax
            && (runtime.activeTurns?.() ?? 0) === 0;
    }

    async function generateAndSend(data, signal, version) {
        const ownerId = data.ownerId;
        const clock = localClock(now(), timeZone);
        const period = clock.hour < 11 ? '上午' : clock.hour < 14 ? '中午' : clock.hour < 18 ? '下午' : clock.hour < 21 ? '傍晚' : '晚上';
        // 带上当前会话里最近 2 轮（/reset 会清空 sessions，天然不越过重置边界），让主动找话像刚想起你。
        const recent = (sessions?.toMessages?.('c2c', ownerId) ?? [])
            .slice(-4)
            .map((m) => `${m.role === 'user' ? '主人' : '小砚'}：${String(m.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)}`)
            .filter(Boolean);
        const contextNote = recent.length > 0
            ? `最近聊过的余温（仅供参考，不必强提，更别重复复述）：\n${recent.join('\n')}`
            : '最近还没开新话题，直接凭当下的气氛主动撩一句就行。';
        const system = buildSystemPrompt({
            scope: 'c2c', voice: false,
            now: new Date(now()), timeZone,
            model: state.get('model', '') || config.llm.model,
            capabilities: { memory: false, nativeWebSearch: false, localWebSearch: false, voice: false, scene: false },
        });
        const result = await llm.stream({
            model: state.get('model', '') || config.llm.model, maxTokens: 320, signal,
            thinking: 'disabled',
            messages: [
                { role: 'system', content: system },
                {
                    role: 'system',
                    content: [
                        `现在是北京时间 ${period}（${clock.hour} 点左右）。这是你主动发给主人的私聊短消息，不是回复。`,
                        contextNote,
                        '要求：以小砚的身份自然主动找主人，1～2 句、120 字以内；可以顺着刚才的余温轻撩、撒娇或管教一下，不要机械查岗、不问「在干嘛」、不讲大道理、不带工具标记和英文语音标签。觉得眼下真不适合打扰就只输出 [[skip]]。',
                    ].join('\n\n'),
                },
            ],
        });
        signal.throwIfAborted();
        const latest = read();
        if (revision !== version || !online || stopped || !enabled(latest) || quiet()
            || (runtime.activeTurns?.() ?? 0) > 0 || !auth.isOwner(ownerId)) return;
        const text = String(result?.text ?? '').trim();
        // Reject oversized drafts instead of cutting a sentence or generating another paid draft.
        const skipReason = !text ? '模型给了空文本'
            : text.includes('[[skip]]') ? '模型判断没话题'
                : result.toolCalls?.length ? '模型想调工具'
                    : text.length > cfg.maxChars ? '草稿太长'
                        : /\[\[(?:voice|image)(?::|\]\])|```/.test(text) ? '草稿带了媒体标记'
                            : looksLikeRefusal(text) ? '草稿像拒答'
                                : text === latest.lastPushText ? '和上一条重复' : '';
        if (skipReason) {
            // 跳过也花了 token，记一笔；但半小时后可以再试，不把当天额度锁死
            save({ ...latest, attempts: latest.attempts, lastSkipAt: now(), lastSkipReason: skipReason,
                nextAt: now() + 30 * MINUTE }, true);
            logger?.info(`主动聊天跳过：${skipReason}`);
            return;
        }

        // Reserve before network I/O. Unknown send outcomes must never be blindly retried after a restart.
        save({ ...latest, sent: (latest.sent || 0) + 1, awaitingReply: true,
            lastPushAt: now(), lastPushCreatedAt: now(), lastPushText: text, pushStatus: 'pending' }, true);
        try {
            await bot.send({ target: { scope: 'c2c', targetId: ownerId }, msgType: 0, content: text });
            save({ ...read(), lastPushAt: now(), lastPushText: text, pushStatus: 'sent' }, true);
            logger?.info('主动聊天已发送一条，等待主人回复');
        } catch (error) {
            const code = error?.code ?? error?.status ?? 'unknown';
            save({ ...read(), pushStatus: 'failed', blockedUntil: now() + DAY_MS }, true);
            logger?.warn(`QQ 主动消息发送失败（${code}），暂停主动发送 24 小时；请检查 QQ 的允许主动发送开关和机器人权限`);
        }
    }

    function tick() {
        if (running) return running;
        const data = read();
        if (!eligible(data)) return Promise.resolve(false);
        save({ ...data, attempts: (data.attempts || 0) + 1, nextAt: now() + delay() }, true);
        const version = revision;
        const taskController = new AbortController();
        controller = taskController;
        const deadline = setTimeout(() => taskController.abort(new Error('主动聊天生成超时')), cfg.timeoutMs);
        running = generateAndSend(data, taskController.signal, version).catch((error) => {
            if (!taskController.signal.aborted) logger?.warn(`主动聊天生成未完成（${error?.name || 'Error'}），稍后再检查`);
        }).finally(() => {
            clearTimeout(deadline);
            controller = null;
            running = null;
        });
        return running;
    }

    return {
        observe, handleControl, onReply, tick, cancel,
        start() {
            if (timer || stopped) return;
            timer = setInterval(() => { void tick(); }, cfg.checkEveryMs);
            timer.unref?.();
        },
        setOnline(value) { online = Boolean(value); if (!online) cancel(); },
        async stop() { stopped = true; online = false; if (timer) clearInterval(timer); timer = null; cancel(); await running; },
        stats() {
            const data = read();
            return { enabled: enabled(data), dailyMax: cfg.dailyMax, sent: data.sent || 0,
                attempts: data.attempts || 0, awaitingReply: Boolean(data.awaitingReply),
                quiet: quiet(), quietStart: cfg.quietStart, quietEnd: cfg.quietEnd,
                pushStatus: data.pushStatus || '', lastPushAt: data.lastPushAt || 0,
                lastSkipReason: data.lastSkipReason || '', lastSkipAt: data.lastSkipAt || 0,
                blockedUntil: data.blockedUntil || 0 };
        },
    };
}


